"""Run the Python tests in several processes at once, and prove that none was left out.

    python scripts/run_tests.py            # half of the processors
    python scripts/run_tests.py -n 3 tests/integration --durations=10

Every process runs whole test files (``--part`` in tests/conftest.py). At the end the lists of what
was collected and what ran are compared: a test that ran in no process, or twice, is a failure.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path

NO_TESTS = 5  # pytest's exit code for a part with no files: fine, as long as the sum is right
ROOT = Path(__file__).resolve().parents[1]


def problems(reports: list[dict[str, list[str]]]) -> list[str]:
    """What is wrong with the parts as a whole; empty when every test ran exactly once."""
    out = []
    collected = Counter(reports[0]["collected"])
    if any(Counter(r["collected"]) != collected for r in reports):
        out.append("the processes did not find the same tests")
    ran = Counter(t for r in reports for t in r["ran"])
    if missing := collected - ran:
        out.append(f"{missing.total()} tests did not run, for example {next(iter(missing))}")
    if extra := ran - collected:
        out.append(f"{extra.total()} tests ran more than once, for example {next(iter(extra))}")
    if not collected:
        out.append("no tests found")
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("-n", type=int, default=max(2, (os.cpu_count() or 2) // 2))
    args, rest = parser.parse_known_args()
    n = max(1, args.n)
    started = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="ppos-tests-") as tmp:
        running = []
        for i in range(1, n + 1):
            report, log = Path(tmp) / f"{i}.json", Path(tmp) / f"{i}.txt"
            cmd = [sys.executable, "-m", "pytest", f"--part={i}/{n}", f"--part-report={report}"]
            with log.open("w", encoding="utf-8") as out:
                process = subprocess.Popen(  # noqa: S603 - this Python, our own arguments
                    [*cmd, *rest], cwd=ROOT, stdout=out, stderr=subprocess.STDOUT
                )
            running.append((process, report, log))
        try:
            codes = [process.wait() for process, _, _ in running]
        except KeyboardInterrupt:
            for process, _, _ in running:
                process.terminate()
                process.wait()
            return 130
        for i, (_, _, log) in enumerate(running, 1):
            print(f"--- part {i} of {n}\n{log.read_text(encoding='utf-8', errors='replace')}")
        if not all(report.exists() for _, report, _ in running):
            print("FAILED: a process ended before its report")
            return 1
        reports = [json.loads(r.read_text(encoding="utf-8")) for _, r, _ in running]
    wrong = problems(reports)
    for line in wrong:
        print(f"FAILED: {line}")
    total = sum(len(r["ran"]) for r in reports)
    ok = not wrong and all(code in (0, NO_TESTS) for code in codes)
    print(
        f"{'ok' if ok else 'FAILED'}: {total} of {len(reports[0]['collected'])} tests ran "
        f"in {n} processes, {time.monotonic() - started:.0f} s"
    )
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
