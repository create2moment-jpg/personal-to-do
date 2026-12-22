"""A large, made-up data folder for speed tests: about five years of heavy use, built in seconds.

Used by ``scripts/bench_api.py`` and ``tests/integration/test_speed.py``. Everything is random words
with a fixed seed, so two runs build the same data. Rows are written with plain SQL (the triggers
still fill the search index), because going through the services would take minutes.

What it holds, with the default sizes: 20,000 tasks (about 1,600 in a roadmap of initiatives, epics
and stories, 900 steps under other tasks, the rest loose), 5,000 notes from one line to several
pages with [[links]] and plain mentions, 2,000 meetings, 60 people, goals, sprints and an audit log.
"""

from __future__ import annotations

import json
import random
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

from ppos.bootstrap import init_database
from ppos.domain.notes import inline_tags
from ppos.domain.wikilinks import parse_links
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import connect

NOW = datetime(2026, 11, 24, 9, 0, tzinfo=timezone.utc)
HUB_NOTE = "n0000000"  # "Atlas launch": many notes link to it or mention it
COMMON_NOTE = "n0000001"  # titled with one everyday word: the worst case for finding mentions
PLAIN_NOTE = "n0000500"  # nobody mentions it
STORY = "r-story-0"
WORDS = [
    "plan",
    "review",
    "write",
    "fix",
    "ship",
    "call",
    "budget",
    "roadmap",
    "report",
    "garden",
    "invoice",
    "trip",
    "draft",
    "team",
    "metric",
    "release",
    "customer",
    "follow",
    "idea",
    "reading",
    "summary",
    "question",
    "answer",
    "contract",
    "offer",
    "schedule",
    "design",
    "prototype",
    "interview",
    "feedback",
    "travel",
    "hotel",
    "ticket",
    "training",
    "course",
    "chapter",
]


def _day(rng: random.Random, spread: int) -> datetime:
    return NOW + timedelta(days=rng.randint(-spread, 30), minutes=rng.randint(0, 540))


def build(data_dir: Path, tasks: int = 20_000, notes: int = 5_000) -> Settings:
    """Create the data folder with its database; returns the settings that open it."""
    settings = Settings(local_data_dir=data_dir, web_dist_dir=data_dir / "no-web")
    init_database(settings)
    rng = random.Random(7)  # noqa: S311  (repeatable made-up data)
    conn = connect(settings.db_path)
    try:
        conn.execute("PRAGMA synchronous = OFF")
        conn.execute("BEGIN IMMEDIATE")
        _planning(conn, rng)
        _tasks(conn, rng, tasks)
        _notes(conn, rng, notes)
        conn.execute("COMMIT")
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    finally:
        conn.close()
    return settings


def _insert(conn: sqlite3.Connection, table: str, rows: list[dict[str, object]]) -> None:
    cols = list(rows[0])
    conn.executemany(
        f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({', '.join('?' for _ in cols)})",
        [tuple(r[c] for c in cols) for r in rows],
    )


def _planning(conn: sqlite3.Connection, rng: random.Random) -> None:
    at = NOW.isoformat()
    stamps = {"created_at": at, "updated_at": at}
    _insert(
        conn, "projects", [{"id": f"p{i}", "name": f"Project {i}", **stamps} for i in range(12)]
    )
    _insert(conn, "people", [{"id": f"h{i}", "name": f"Person {i}", "created_at": at} for i in range(60)])  # fmt: skip
    _insert(conn, "topics", [{"id": f"c{i}", "name": f"Topic {i}", "created_at": at} for i in range(12)])  # fmt: skip
    goals: list[dict[str, object]] = []
    for i in range(40):
        horizon, period = [("year", "2026"), ("quarter", "2026-Q4"), ("month", "2026-11")][i % 3]
        goals.append({"id": f"g{i}", "title": f"Goal {i}", "horizon": horizon, "period": period, **stamps})  # fmt: skip
    _insert(conn, "goals", goals)
    sprints: list[dict[str, object]] = []
    for i in range(50):
        start = NOW.date() - timedelta(days=14 * i + 1)
        sprints.append({
            "id": f"s{i}", "name": f"Sprint {50 - i}", "start_date": start.isoformat(),
            "end_date": (start + timedelta(days=13)).isoformat(),
            "status": "completed" if i else "active", **stamps,
        })  # fmt: skip
    _insert(conn, "sprints", sprints)
    _insert(conn, "meeting_series", [
        {"series_key": f"k{i}", "title": f"Weekly {i}", "updated_at": at} for i in range(30)
    ])  # fmt: skip
    meetings: list[dict[str, object]] = []
    for i in range(2000):
        start_at = _day(rng, 1800)
        series = rng.randrange(60)
        meetings.append({
            "id": f"m{i}", "source": "ics", "external_key": f"x{i}",
            "series_key": f"k{series}" if series < 30 else None,
            "title": f"{rng.choice(WORDS)} meeting {i}", "start_at": start_at.isoformat(),
            "end_at": (start_at + timedelta(minutes=30)).isoformat(),
            "note": " ".join(rng.choices(WORDS, k=20)) if i % 3 == 0 else "",
            "topic_id": f"c{rng.randrange(12)}", **stamps,
        })  # fmt: skip
    _insert(conn, "meetings", meetings)
    conn.executemany(
        "INSERT INTO meeting_people (meeting_id, person_id) VALUES (?,?)",
        [(f"m{i}", f"h{p}") for i in range(2000) for p in rng.sample(range(60), 4)],
    )


def _tasks(conn: sqlite3.Connection, rng: random.Random, count: int) -> None:
    rows: list[dict[str, object]] = []

    def add(tid: str, title: str, parent: str | None = None, kind: str = "task") -> str:
        status = rng.choices(["done", "backlog", "planned", "in_progress", "blocked"], [60, 25, 10, 3, 2])[0]  # fmt: skip
        day = _day(rng, 1800 if status == "done" else 20)
        stored = kind == "task" and status in ("done", "planned", "in_progress")
        rows.append({
            "id": tid, "title": title, "kind": kind, "parent_id": parent, "status": status,
            "description": " ".join(rng.choices(WORDS, k=25)) if rng.random() < 0.3 else "",
            "priority": rng.randint(1, 4), "estimate_minutes": rng.choice([None, 15, 30, 60, 120]),
            "project_id": f"p{rng.randrange(12)}", "tags": json.dumps(rng.sample(WORDS, rng.choice([0, 0, 1, 2]))),
            "scheduled_date": day.date().isoformat() if stored else None,
            "due_date": day.date().isoformat() if rng.random() < 0.1 else None,
            "goal_id": f"g{rng.randrange(40)}" if rng.random() < 0.05 else None,
            "sprint_id": f"s{rng.randrange(50)}" if rng.random() < 0.1 else None,
            "position": float(len(rows)), "outline_position": float(len(rows) + 1),
            "created_at": (day - timedelta(days=3)).isoformat(), "updated_at": day.isoformat(),
            "completed_at": day.isoformat() if status == "done" else None,
            "deleted_at": day.isoformat() if parent is None and kind == "task" and rng.random() < 0.02 else None,
        })  # fmt: skip
        return tid

    roadmap = min(1600, count // 5)
    stories: list[str] = []
    for i in range(6):
        ini = add(f"r-ini-{i}", f"Initiative {i}", kind="initiative")
        for e in range(4):
            epic = add(f"r-epic-{i}-{e}", f"Epic {i}.{e}", ini, "epic")
            for _ in range(4):
                n = len(stories)
                stories.append(add(f"r-story-{n}", f"Story {n}", epic, "story"))
    while len(rows) < roadmap:
        i = len(rows)
        add(f"t{i:07d}", f"{rng.choice(WORDS)} {rng.choice(WORDS)} {i}", rng.choice(stories))
    steps = min(900, count // 10)
    while len(rows) < roadmap + steps:
        i = len(rows)
        whole = add(f"t{i:07d}", f"{rng.choice(WORDS)} with steps {i}")
        for s in range(3):
            add(f"t{i:07d}-{s}", f"step {s} {rng.choice(WORDS)}", whole)
    while len(rows) < count:
        i = len(rows)
        add(f"t{i:07d}", f"{rng.choice(WORDS)} {rng.choice(WORDS)} {i}")
    _insert(conn, "tasks", rows)
    ids = [str(r["id"]) for r in rows if r["kind"] == "task"]
    conn.executemany(
        "INSERT OR IGNORE INTO task_dependencies (task_id, depends_on) VALUES (?,?)",
        [(ids[i + 1], ids[i]) for i in range(0, len(ids) - 1, 40)],
    )
    conn.executemany(
        "INSERT INTO audit_log (at, actor, entity_type, entity_id, action, details)"
        " VALUES (?, 'user', 'task', ?, ?, ?)",
        [(NOW.isoformat(), t, a, '{"title": "x"}') for a in ("create", "move") for t in ids],
    )


def _notes(conn: sqlite3.Connection, rng: random.Random, count: int) -> None:
    titles = [f"{rng.choice(WORDS)} {rng.choice(WORDS)} {i}" for i in range(count)]
    titles[:2] = ["Atlas launch", "Review"]
    rows: list[dict[str, object]] = []
    links: list[tuple[object, ...]] = []
    for i, title in enumerate(titles):
        lines = [" ".join(rng.choices(WORDS, k=12)) for _ in range(rng.choice([2, 8, 8, 20, 80]))]
        if rng.random() < 0.3:
            lines.append(f"see [[{rng.choice(titles)}]] and [[{rng.choice(titles)}|this]]")
        if rng.random() < 0.05:
            lines.append("part of [[Atlas launch]]")
        elif rng.random() < 0.04:
            lines.append("notes for the atlas launch, second try")
        if rng.random() < 0.3:
            lines.append(f"#{rng.choice(WORDS)}")
        rng.shuffle(lines)
        body = "\n".join(lines)
        at = (NOW - timedelta(minutes=rng.randint(0, 2_600_000))).isoformat()
        rows.append({
            "id": f"n{i:07d}", "title": title, "body": body, "kind": "general",
            "tags": json.dumps(rng.sample(WORDS, rng.choice([0, 1, 2]))),
            "inline_tags": json.dumps(inline_tags(body)), "project_id": None,
            "last_snapshot_at": at, "created_at": at, "updated_at": at,
        })  # fmt: skip
        links += [
            (f"n{i:07d}", k.key, k.target, k.heading, k.alias, k.start) for k in parse_links(body)
        ]
    _insert(conn, "notes", rows)
    conn.executemany(
        "INSERT INTO note_links (source_id, target_key, target, heading, alias, position)"
        " VALUES (?,?,?,?,?,?)",
        links,
    )
    conn.executemany(
        "INSERT INTO note_versions (note_id, version, title, body, created_at, reason)"
        " VALUES (?, 1, ?, ?, ?, 'created')",
        [(r["id"], r["title"], r["body"], r["created_at"]) for r in rows],
    )
