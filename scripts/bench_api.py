#!/usr/bin/env python
"""Time the main API endpoints on a synthetic data folder (nothing of yours is touched).

    .venv/bin/python scripts/bench_api.py [--tasks 20000] [--notes 5000] [--keep]

Builds a throwaway data folder in the system temp directory (``synthetic_data.py``: a roadmap,
linked notes, meetings, people), starts the real server on a free local port, and prints how long
each read takes:
alone, six at once, and while another connection holds the database write lock (a slow save).
The folder is deleted afterwards unless ``--keep`` is given.
"""

from __future__ import annotations

import argparse
import contextlib
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "packages"), str(ROOT / "apps" / "api")]

from synthetic_data import COMMON_NOTE, HUB_NOTE, build  # noqa: E402  (after the path above)

BENCH_KEY = "bench-only"  # a throwaway server on a throwaway folder
ENDPOINTS = [
    "/api/today",
    "/api/weeks/2026-11-24",
    "/api/calendar/month/2026-11",
    "/api/tasks?limit=200",
    "/api/tasks/count",
    "/api/tasks/blocked-ids",
    "/api/tasks/without-estimate",
    "/api/tasks/roadmap",
    "/api/tasks/roadmap?loose=true",
    "/api/tasks/rollups",
    "/api/tasks/trails",
    "/api/notes",
    "/api/notes/tags",
    "/api/notes/titles",
    "/api/notes/graph",
    f"/api/notes/{HUB_NOTE}/connections",
    f"/api/notes/{COMMON_NOTE}/connections",
    "/api/search?q=planning",
    "/api/projects",
    "/api/projects/stats",
    "/api/people-overview",
    "/api/people-overview/h1",
    "/api/insights/trends",
    "/api/assistant/status",
]


def get(port: int, path: str) -> float:
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}{path}", headers={"Authorization": f"Bearer {BENCH_KEY}"}
    )
    start = time.perf_counter()
    with contextlib.suppress(urllib.error.HTTPError):  # a 4xx is quick; not what this measures
        urllib.request.urlopen(req, timeout=60).read()  # noqa: S310  (http://127.0.0.1)
    return time.perf_counter() - start


def parallel(port: int, path: str, n: int = 6) -> float:
    start = time.perf_counter()
    threads = [threading.Thread(target=get, args=(port, path)) for _ in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return time.perf_counter() - start


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--tasks", type=int, default=20000)
    ap.add_argument("--notes", type=int, default=5000)
    ap.add_argument("--keep", action="store_true", help="keep the temporary data folder")
    args = ap.parse_args()

    tmp = Path(tempfile.mkdtemp(prefix="ppos-bench-"))
    data = tmp / "data"
    server: subprocess.Popen[bytes] | None = None
    try:
        print(f"building {args.tasks} tasks and {args.notes} notes in {data} ...", flush=True)
        build(data, args.tasks, args.notes)
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        env = {
            **os.environ,
            "PPOS_LOCAL_DATA_DIR": str(data),
            "PPOS_API_TOKEN": BENCH_KEY,
            "PPOS_ENV_FILE": str(tmp / "none.env"),
            "PYTHONPATH": os.pathsep.join([str(ROOT / "packages"), str(ROOT / "apps" / "api")]),
        }
        server = subprocess.Popen(  # noqa: S603
            [sys.executable, "-c",
             "import uvicorn; from ppos_api.main import create_app;"
             f"uvicorn.run(create_app(), host='127.0.0.1', port={port}, log_level='warning')"],
            env=env,
        )  # fmt: skip
        for _ in range(100):
            try:
                get(port, "/api/health")
                if get(port, "/api/health") < 1:
                    break
            except OSError:
                time.sleep(0.2)
        db = data / "db" / "ppos.sqlite3"

        print(f"\n{'endpoint':36} {'one':>8} {'6 at once':>10} {'during a write':>15}")
        for path in ENDPOINTS:
            get(port, path)  # warm the caches
            one = min(get(port, path) for _ in range(3))
            many = parallel(port, path)
            other = sqlite3.connect(
                str(db), isolation_level=None, timeout=1, check_same_thread=False
            )
            other.execute("BEGIN IMMEDIATE")
            blocked = threading.Timer(1.5, other.execute, args=("ROLLBACK",))
            blocked.start()
            during = get(port, path)
            blocked.join()
            other.close()
            print(f"{path:36} {one * 1000:7.0f}ms {many * 1000:8.0f}ms {during * 1000:13.0f}ms")
        print("\n'during a write': another connection holds the write lock for 1.5 s.")
        return 0
    finally:
        if server is not None:
            server.terminate()
            try:
                server.wait(10)
            except subprocess.TimeoutExpired:
                server.kill()
        if args.keep:
            print(f"kept {tmp}")
        else:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
