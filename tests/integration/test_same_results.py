"""The fast reads (B-081) answer exactly what the slow, obvious ones did.

The slow versions are kept here as the reference: they read every row and apply the rule. Random
data, including text that the full-text index reads differently from Python, compares the two.
"""

from __future__ import annotations

import random
import re
import sqlite3
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest

from ppos.application.calendar import month_marks
from ppos.application.ports import NoteQuery, TaskQuery
from ppos.bootstrap import Container
from ppos.domain.notes import Note
from ppos.domain.rollup import compute_rollups, compute_trails
from ppos.domain.tasks import Task, TaskKind, TaskStatus, TreeRow
from ppos.domain.wikilinks import parse_links, snippet, title_key, unlinked_mentions
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR
from ppos.infrastructure.mention_sql import _UNUSUAL, HAS_UNUSUAL_SQL, UNUSUAL, phrase_query

NOW = datetime(2026, 11, 24, 9, 0, tzinfo=timezone.utc)


# -- the slow versions ---------------------------------------------------------------------------
def slow_mentions(body: str, title: str) -> list[tuple[int, int]]:
    if len(title.strip()) < 3:
        return []
    words = [re.escape(w) for w in title.split()]
    pattern = re.compile(r"(?<![\w\[])" + r"\s+".join(words) + r"(?![\w\]])", re.IGNORECASE)
    blocked = [m.span() for m in re.finditer(r"^(```|~~~).*?^\1", body, re.M | re.S)]
    blocked += [m.span() for m in re.finditer(r"`[^`\n]+`", body)]
    blocked += [(lk.start, lk.end) for lk in parse_links(body)]
    return [
        m.span() for m in pattern.finditer(body) if not any(a <= m.start() < b for a, b in blocked)
    ]


def slow_connections(notes: list[Note], note: Note) -> dict[str, Any]:
    key = title_key(note.title)
    others = [n for n in notes if n.id != note.id]
    linking = {n.id for n in others if any(lk.key == key for lk in parse_links(n.body))}
    backlinks = [
        {
            "note_id": n.id,
            "title": n.title,
            "snippets": [
                snippet(n.body, lk.start, lk.end) for lk in parse_links(n.body) if lk.key == key
            ][:3],
        }
        for n in others
        if n.id in linking
    ]
    unlinked = [
        {
            "note_id": n.id,
            "title": n.title,
            "count": len(spans),
            "snippets": [snippet(n.body, a, b) for a, b in spans[:2]],
        }
        for n in others
        if n.id not in linking and (spans := slow_mentions(n.body, note.title))
    ]
    backlinks.sort(key=lambda b: str(b["title"]).casefold())
    unlinked.sort(key=lambda u: (-int(str(u["count"])), str(u["title"]).casefold()))
    return {"backlinks": backlinks, "unlinked": unlinked[:30]}


def all_tree_rows(c: Container) -> list[TreeRow]:
    with c.uow.read() as uow:
        rows = uow.conn.execute(
            "SELECT id FROM tasks WHERE deleted_at IS NULL"
            " ORDER BY outline_position, created_at, rowid"
        ).fetchall()
        tasks = [uow.tasks.get(r[0]) for r in rows]
    return [
        TreeRow(t.id, t.parent_id, t.kind, t.title, t.status, t.estimate_minutes,
                t.scheduled_date, t.due_date)
        for t in tasks if t
    ]  # fmt: skip


def slow_roadmap(c: Container, include_loose: bool) -> list[Task]:
    rows = all_tree_rows(c)
    wanted: set[str] = set()
    stack = [r.id for r in rows if r.kind != TaskKind.TASK]
    if include_loose:
        stack += [
            r.id for r in rows
            if r.parent_id is None and r.kind == TaskKind.TASK and r.status != TaskStatus.DONE
        ]  # fmt: skip
    while stack:
        tid = stack.pop()
        if tid not in wanted:
            wanted.add(tid)
            stack.extend(r.id for r in rows if r.parent_id == tid)
    return [c.tasks.get(t) for t in sorted(wanted)]


# -- notes ---------------------------------------------------------------------------------------
# words and glue that make trouble: signs, accents, case oddities, old and new emoji, other scripts
PIECES = [
    "plan", "Plan", "PLAN", "planning", "plans", "review", "café", "cafe\u0301", "CAFÉ", "Straße",
    "strasse", "fiş", "fıx", "fix", "FİX", "Kilo", "\u212ailo", "ſet", "set", "Ωmega", "ωmega",
    "Ἰωτα", "ιωτα", "ВОДА", "вода", "会议", "会议记录", "C++", "c", "R&D", "#plan", "plan_b", "x2",
    "🚀", "🤖", "👀", "!!!", "-", "…", "\ue000", "'", '"', "Ǆ", "ǆ", "\u0378", "नमस्ते", "ⰯⰯ", "Ⱟⱟⱟ",
]  # fmt: skip
GLUE = [" ", " ", " ", " ", "", "  ", "\n", "\t", "\u00a0", "-", ".", "`", "[[", "]]", "[", "\\["]


def _text(rng: random.Random, n: int) -> str:
    return "".join(rng.choice(PIECES) + rng.choice(GLUE) for _ in range(n))


@pytest.mark.parametrize("seed", range(6))
def test_connections_equal_reading_every_note(container: Container, seed: int) -> None:
    rng = random.Random(seed)
    titles = [
        " ".join(_text(rng, rng.randint(1, 3)).split())[:80] or "Untitled" for _ in range(120)
    ]
    titles[:4] = ["plan", "R&D", "!!!", "C++"]
    now = NOW
    with container.uow() as uow:
        for i, title in enumerate(titles):
            body = _text(rng, rng.randint(0, 60))
            for _ in range(rng.randint(0, 4)):
                name = rng.choice(titles)
                if rng.random() < 0.3:
                    name = rng.choice([name.upper(), name.lower(), name.title()])
                if rng.random() < 0.4:
                    name = f"[[{name}{rng.choice(['', '|so', '#part'])}]]"
                body += rng.choice([" ", "\n", "🤖", "🚀", "(", "ı", "\u0301"]) + name
                body += rng.choice([" ", "\n", "🤖", "🚀", ")", "ı", "\u0301", "s"])
            now += timedelta(minutes=1)
            note = Note(id=f"n{i}", title=title, body=body, created_at=now, updated_at=now)
            uow.notes.add(note)
            uow.notes.replace_links(
                note.id,
                [(k.key, k.target, k.heading, k.alias, k.start) for k in parse_links(body)],
            )
        uow.commit()
    notes = container.notes.find(NoteQuery(limit=1000))
    notes.sort(key=lambda n: n.updated_at, reverse=True)
    found = 0
    for note in notes:
        got = container.notes.connections(note.id)
        want = slow_connections(notes, note)
        assert got["unlinked"] == want["unlinked"], note.title
        # equal titles used to come in any order: compare them as a set
        assert sorted(got["backlinks"], key=str) == sorted(want["backlinks"], key=str), note.title
        found += len(want["unlinked"])
        for other in notes[:20]:
            assert unlinked_mentions(other.body, note.title) == slow_mentions(
                other.body, note.title
            )
    assert found > 100  # the data does exercise the rule


def test_a_locked_note_is_never_a_mention(container: Container) -> None:
    n = container.notes
    target = n.create("Harbour plan")
    secret = n.create("Private", "about the harbour plan 🤖")
    assert [u["title"] for u in n.connections(target.id)["unlinked"]] == ["Private"]
    container.locks.setup("correct horse battery")
    n.lock(secret.id)
    assert n.connections(target.id)["unlinked"] == []


def test_unusual_characters_cover_every_difference_between_sqlite_and_python() -> None:
    """Outside the listed ranges a word ends for SQLite where it ends for Python, and letters that
    are equal when case is ignored are equal in the full-text index."""
    usual = [
        i for i in range(1, 0x20000)
        if not 0xD800 <= i < 0xE000 and not any(a <= i <= b for a, b in UNUSUAL)
    ]  # fmt: skip
    db = sqlite3.connect(":memory:")
    db.execute("CREATE VIRTUAL TABLE t USING fts5 (body, tokenize = 'porter unicode61')")

    def hits(texts: dict[int, str], query: str) -> set[int]:
        db.execute("DELETE FROM t")
        db.executemany("INSERT INTO t (rowid, body) VALUES (?,?)", texts.items())
        return {r[0] for r in db.execute("SELECT rowid FROM t WHERE t MATCH ?", (query,))}

    signs = [i for i in usual if not re.match(r"\w", chr(i))]
    assert hits({i: f"foo{chr(i)} x" for i in signs}, "foo") == set(signs)
    assert hits({i: f"x {chr(i)}foo" for i in signs}, "foo") == set(signs)
    spaces = [i for i in usual if chr(i).isspace()]
    assert hits({i: f"foo{chr(i)}bar" for i in spaces}, '"foo bar"') == set(spaces)

    db.execute("CREATE VIRTUAL TABLE v USING fts5vocab (t, 'instance')")
    letters = [i for i in usual if chr(i).isalnum()]
    hits({i: f"qa{chr(i)}zb" for i in letters}, "x")
    terms = {doc: term for term, doc in db.execute("SELECT term, doc FROM v")}
    assert len(terms) == len(letters)  # one word each: every letter is a letter for SQLite too
    groups: dict[str, set[int]] = {}
    for i in letters:
        groups.setdefault(chr(i).upper().lower(), set()).add(i)
    for i in letters:
        for same in groups[chr(i).upper().lower()]:
            if same in terms and re.fullmatch(chr(i), chr(same), re.I):
                assert terms[i] == terms[same], (hex(i), hex(same))
    # and no usual letter has an unusual other case, except the plain i
    unusual_letters = [i for a, b in UNUSUAL for i in range(a, min(b, 0x1FFFF) + 1)]
    for i in unusual_letters:
        for other in {chr(i).lower(), chr(i).upper()}:
            if len(other) == 1 and not _UNUSUAL.match(other):
                assert phrase_query(chr(i) + "abc") is None, hex(i)


def test_migration_and_code_name_the_same_characters(container: Container) -> None:
    sql = next(DEFAULT_MIGRATIONS_DIR.glob("*_note_unusual_characters.up.sql")).read_text("utf-8")
    assert re.sub(r"\s+", "", HAS_UNUSUAL_SQL) in re.sub(r"\s+", "", sql)
    with container.uow.read() as uow:
        plan = uow.conn.execute(
            f"EXPLAIN QUERY PLAN SELECT id FROM notes WHERE {HAS_UNUSUAL_SQL}"
        ).fetchall()
    assert "ix_notes_unusual" in plan[0]["detail"]


# -- roadmap -------------------------------------------------------------------------------------
@pytest.mark.parametrize("seed", range(5))
def test_roadmap_rollups_and_trails_equal_reading_every_task(
    container: Container, seed: int
) -> None:
    rng = random.Random(seed)
    ids: list[str] = []
    with container.uow() as uow:
        for i in range(250):
            kind = rng.choices(list(TaskKind), [1, 2, 3, 14])[0]
            status = rng.choice(list(TaskStatus))
            day = (NOW + timedelta(days=rng.randint(-20, 20))).date()
            uow.tasks.add(
                Task(
                    id=f"t{rng.random()}", title=f"T{i}", created_at=NOW, updated_at=NOW,
                    status=status, kind=kind,
                    parent_id=rng.choice(ids) if ids and rng.random() < 0.6 else None,
                    estimate_minutes=rng.choice([None, 0, 30, 60]),
                    scheduled_date=rng.choice([None, day]), due_date=rng.choice([None, None, day]),
                    outline_position=float(rng.randint(1, 5)),
                    deleted_at=NOW if rng.random() < 0.08 else None,
                )
            )  # fmt: skip
            ids = [r[0] for r in uow.conn.execute("SELECT id FROM tasks")]
        if seed == 0:  # a damaged tree with a loop must not hang or differ
            uow.conn.execute("UPDATE tasks SET parent_id = ? WHERE id = ?", (ids[1], ids[0]))
            uow.conn.execute("UPDATE tasks SET parent_id = ? WHERE id = ?", (ids[0], ids[1]))
        uow.commit()
    rows = all_tree_rows(container)
    rollups = compute_rollups(rows, container.clock.today())
    assert list(container.tasks.rollups().items()) == list(rollups.items()) and rollups
    trails = compute_trails(rows)
    assert list(container.tasks.trails().items()) == list(trails.items()) and trails
    everything = container.tasks.find(TaskQuery(limit=1000))
    parents = {t.parent_id for t in everything if t.is_subtask}
    assert container.tasks.without_estimate() == [
        t.id for t in everything
        if t.is_open and t.kind == TaskKind.TASK and not t.is_subtask
        and t.id not in parents and not t.estimate_minutes
    ]  # fmt: skip
    for loose in (False, True):
        assert container.tasks.roadmap(loose) == slow_roadmap(container, loose)


# -- people and the month view -------------------------------------------------------------------
def test_people_pages_equal_searching_everything(container: Container) -> None:
    rng = random.Random(3)
    names = ["Ann", "Ann Lee", "Lee", "O'Neil-Smith", "İpek", "Ipek", "Zoë", "zoe", "Bo 🤖", "+1"]
    for name in names:
        container.people.add(name)
    pieces = [
        *names,
        "ask",
        "call",
        "about",
        "ANN  LEE",
        "ann-lee",
        "Annie",
        "ıpek",
        "ZOË",
        "oneil",
    ]
    for i in range(150):
        text = "".join(
            rng.choice(pieces) + rng.choice([" ", " ", "", "\n", "🤖"]) for _ in range(6)
        )
        status = TaskStatus.BACKLOG
        t = container.tasks.create(f"t{i} {text}", description=rng.choice(["", rng.choice(pieces)]))
        if i % 5 == 0:
            status = TaskStatus.DONE
            container.tasks.move(t.id, status=status)
        body = f"{text}\n[[{rng.choice(names)}]]" if i % 3 == 0 else text
        container.notes.create(rng.choice([f"note {i}", rng.choice(names)]), body)
    open_tasks = container.tasks.find(
        TaskQuery(statuses=tuple(s for s in TaskStatus if s != TaskStatus.DONE), limit=1000)
    )
    notes = container.notes.find(NoteQuery(limit=1000))

    def names_it(text: str, name: str) -> bool:
        words = r"\s+".join(re.escape(w) for w in name.split())
        return re.search(rf"(?<!\w){words}(?!\w)", text, re.I) is not None

    summaries = container.people.all()
    assert {s.person.name for s in summaries} == set(names)
    for s in summaries:
        name = s.person.name
        follow = [t.id for t in open_tasks if names_it(f"{t.title} {t.description}", name)]
        assert s.follow_ups == len(follow), name
        detail = container.people.detail(s.person.id)
        assert [f["id"] for f in detail.follow_ups] == follow[:30], name
        about = {
            n.id for n in notes
            if names_it(n.body, name) or title_key(n.title) == title_key(name)
            or any(lk.key == title_key(name) for lk in parse_links(n.body))
        }  # fmt: skip
        got = {n["id"] for n in detail.notes}
        assert got <= about and len(got) == min(30, len(about)), name


def test_month_counts_equal_counting_every_task(container: Container, tmp_path: Path) -> None:
    rng = random.Random(5)
    rows = []
    with container.uow() as uow:
        for i in range(300):
            at = NOW + timedelta(hours=rng.randint(-900, 900))
            status = rng.choice([TaskStatus.DONE, TaskStatus.PLANNED, TaskStatus.BACKLOG])
            t = Task(
                id=f"t{i}", title="x", created_at=NOW, updated_at=NOW, status=status,
                scheduled_date=at.date() if status == TaskStatus.PLANNED else None,
                due_date=at.date() if rng.random() < 0.4 else None,
                completed_at=at if status == TaskStatus.DONE else None,
            )  # fmt: skip
            uow.tasks.add(t)
            rows.append(t)
        uow.commit()
    marks = month_marks(
        "2026-11", container.tasks, container.meetings, container.settings_service.tz
    )
    zone = container.settings_service.tz()
    due = Counter(t.due_date for t in rows if t.due_date and t.status != TaskStatus.DONE)
    done = Counter(t.completed_at.astimezone(zone).date() for t in rows if t.completed_at)
    assert len(marks) > 20
    for m in marks:
        assert (m.due, m.done) == (due[m.day], done[m.day]), m.day
