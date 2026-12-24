"""`ppos import`: check, apply, idempotency, matching, problems with paths, safety."""

from __future__ import annotations

import copy
import json
import os
from datetime import date
from pathlib import Path
from typing import Any

import pytest

from ppos.application.ports import NoteQuery, TaskQuery
from ppos.bootstrap import Container, build_container
from ppos.cli import main
from ppos.domain.import_format import validate
from ppos.domain.notes import NoteKind
from ppos.domain.tasks import Priority, TaskStatus
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, REPO_ROOT, Settings
from ppos.infrastructure.db import connect

SCHEMA = json.loads((REPO_ROOT / "schemas" / "import.v1.json").read_text(encoding="utf-8"))
PROMPTS = REPO_ROOT / "prompts" / "14_migration"


def doc(**sections: Any) -> dict[str, Any]:
    return {"format": "ppos-import", "version": 1, "source": "Todoist", **sections}


def full_doc() -> dict[str, Any]:
    return doc(
        projects=[
            {"ref": "p1", "name": "Garden", "emoji": "🌱", "area": "Home", "notes": "Spring."}
        ],
        people=[
            {"ref": "u1", "name": "Alex Example", "role": "Neighbour", "talking_points": "- fence"}
        ],
        tasks=[
            {
                "ref": "t1",
                "title": "Buy compost",
                "project": "p1",
                "status": "planned",
                "scheduled_date": "2026-12-14",
                "start_time": "09:30",
                "due_date": "2026-12-20",
                "priority": 2,
                "estimate_minutes": 45,
                "tags": ["#Errand", "home"],
                "notes": "from the old tool",
                "subtasks": [{"title": "Check hours", "done": True}, {"title": "Bring car"}],
            },
            {
                "ref": "t2",
                "title": "Water plants",
                "project": "garden",
                "scheduled_date": "2026-12-14",
                "repeat": "every mon",
                "depends_on": ["t1", "t3"],
            },
            {
                "ref": "t3",
                "title": "Order seeds",
                "status": "done",
                "completed_on": "2026-11-30",
            },
        ],
        notes=[
            {
                "ref": "n1",
                "title": "Garden plan",
                "body": "# Plan\n\n- beans",
                "kind": "project",
                "tags": ["garden"],
                "project": "Garden",
                "note_date": "2026-11-01",
            }
        ],
        meetings=[
            {
                "ref": "m1",
                "title": "Fence chat",
                "start": "2026-12-01T18:00:00+01:00",
                "minutes": 20,
                "attendees": ["u1", "Sam New"],
                "notes": "Split the cost.",
            }
        ],
    )


@pytest.fixture
def data(tmp_path: Path) -> Path:
    d = tmp_path / "data"
    assert main(["--data-dir", str(d), "migrate", "up", "--no-backup"]) == 0
    return d


def write(tmp_path: Path, name: str, content: Any) -> str:
    path = tmp_path / name
    path.write_text(json.dumps(content), encoding="utf-8")
    return str(path)


def run(data: Path, *args: str) -> int:
    return main(["--data-dir", str(data), "import", *args])


def container(data: Path) -> Container:
    return build_container(Settings(local_data_dir=data))


def counts(c: Container) -> tuple[int, int, int, int, int]:
    return (
        len(c.tasks.find(TaskQuery(limit=1000, top_level_only=False))),
        len(c.projects.find(include_archived=True)),
        len(c.meetings.people()),
        len(c.notes.find(NoteQuery(limit=1000))),
        len(c.meetings.between(date(2020, 1, 1), date(2030, 1, 1))[0]),
    )


def test_dry_run_changes_nothing(
    tmp_path: Path, data: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    f = write(tmp_path, "a.json", full_doc())
    before = counts(container(data))
    assert run(data, f) == 0
    out = capsys.readouterr().out
    assert "dry run" in out and 'CREATE  "Garden"' in out and "No problems found" in out
    assert counts(container(data)) == before == (0, 0, 0, 0, 0)
    assert not (data / "import").exists()
    assert not list((data / "backups").glob("*pre-import*"))


def test_apply_creates_everything_with_the_right_fields(tmp_path: Path, data: Path) -> None:
    assert run(data, write(tmp_path, "a.json", full_doc()), "--apply") == 0
    c = container(data)
    [project] = c.projects.find()
    assert (project.name, project.emoji, project.area, project.description) == (
        "Garden", "🌱", "Home", "Spring.",
    )  # fmt: skip
    [person] = [s for s in c.people.all() if s.person.name == "Alex Example"]
    assert person.role == "Neighbour"
    assert c.people.detail(person.person.id).talking_points == "- fence"
    assert "Sam New" in {s.person.name for s in c.people.all()}  # created from the attendees

    tasks = {t.title: t for t in c.tasks.find(TaskQuery(limit=100, top_level_only=False))}
    compost, water, seeds = tasks["Buy compost"], tasks["Water plants"], tasks["Order seeds"]
    assert compost.status == TaskStatus.PLANNED and compost.project_id == project.id
    assert compost.scheduled_date == date(2026, 12, 14) and compost.timebox_start == "09:30"
    assert compost.due_date == date(2026, 12, 20) and compost.priority == Priority.P2
    assert compost.estimate_minutes == 45 and compost.tags == ["errand", "home"]
    assert compost.notes == "from the old tool"
    assert water.recurrence == "FREQ=WEEKLY;BYDAY=MO" and water.project_id == project.id
    assert seeds.status == TaskStatus.DONE and seeds.completed_at is not None
    assert seeds.completed_at.astimezone(c.settings_service.tz()).date() == date(2026, 11, 30)
    subs = {t.title: t for t in tasks.values() if t.parent_id == compost.id}
    assert set(subs) == {"Check hours", "Bring car"}
    assert subs["Check hours"].status == TaskStatus.DONE
    assert (
        subs["Bring car"].status == TaskStatus.BACKLOG
        and subs["Bring car"].project_id == project.id
    )
    assert set(c.tasks.dependencies_of(water.id)) == {compost.id, seeds.id}

    [note] = c.notes.find(NoteQuery(limit=10))
    assert (note.kind, note.note_date, note.project_id) == (
        NoteKind.PROJECT, date(2026, 11, 1), project.id,
    )  # fmt: skip
    assert "garden" in note.tags and c.notes.get(note.id).body == "# Plan\n\n- beans"
    [meeting] = c.meetings.between(date(2026, 12, 1), date(2026, 12, 2))[0]
    assert meeting.title == "Fence chat" and meeting.note == "Split the cost."
    assert (
        meeting.duration_minutes == 20
        and meeting.start_at.isoformat() == "2026-12-01T17:00:00+00:00"
    )
    assert len(meeting.people_ids) == 2


def test_rerun_is_idempotent(
    tmp_path: Path, data: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    f = write(tmp_path, "a.json", full_doc())
    assert run(data, f, "--apply") == 0
    after_first = counts(container(data))
    capsys.readouterr()
    assert run(data, f) == 0
    out = capsys.readouterr().out
    assert "skipped (already imported)" in out and "Nothing new to import" in out
    assert run(data, f, "--apply") == 0
    assert counts(container(data)) == after_first
    assert len(list(data.joinpath("backups").glob("*pre-import*"))) == 1


def test_overlapping_file_only_adds_what_is_new(tmp_path: Path, data: Path) -> None:
    first = full_doc()
    assert run(data, write(tmp_path, "a.json", first), "--apply") == 0
    second = copy.deepcopy(first)
    second["tasks"].append(
        {"ref": "t4", "title": "Compost bin", "project": "p1", "depends_on": ["t1"]}
    )
    assert run(data, write(tmp_path, "b.json", second), "--apply") == 0
    c = container(data)
    titles = [t.title for t in c.tasks.find(TaskQuery(limit=100)) if t.parent_id is None]
    assert sorted(titles) == ["Buy compost", "Compost bin", "Order seeds", "Water plants"]
    new = next(t for t in c.tasks.find(TaskQuery(limit=100)) if t.title == "Compost bin")
    assert len(c.tasks.dependencies_of(new.id)) == 1  # points at the task imported earlier


def test_existing_project_and_person_are_matched_not_changed(
    tmp_path: Path, data: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    c = container(data)
    mine = c.projects.create("GARDEN", description="mine")
    c.people.add("alex example", role="Friend")
    f = write(tmp_path, "a.json", full_doc())
    assert run(data, f) == 0
    out = capsys.readouterr().out
    assert 'MATCHED "Garden"' in out and 'MATCHED "Alex Example"' in out
    assert run(data, f, "--apply") == 0
    c = container(data)
    assert [p.name for p in c.projects.find()] == ["GARDEN"]
    assert c.projects.find()[0].description == "mine"
    people = [s for s in c.people.all() if s.person.name.lower() == "alex example"]
    assert len(people) == 1 and people[0].role == "Friend"
    compost = next(t for t in c.tasks.find(TaskQuery(limit=100)) if t.title == "Buy compost")
    assert compost.project_id == mine.id


def test_two_files_share_refs(tmp_path: Path, data: Path) -> None:
    a = doc(
        projects=[{"ref": "p1", "name": "Home"}],
        tasks=[{"ref": "1", "title": "A", "depends_on": ["2"]}],
    )
    b = doc(tasks=[{"ref": "2", "title": "B", "project": "p1"}])
    assert run(data, write(tmp_path, "a.json", a)) == 1  # alone, "2" is unknown
    f1, f2 = write(tmp_path, "a.json", a), write(tmp_path, "b.json", b)
    assert run(data, f1, f2, "--apply") == 0
    c = container(data)
    tasks = {t.title: t for t in c.tasks.find(TaskQuery(limit=10))}
    assert c.tasks.dependencies_of(tasks["A"].id) == [tasks["B"].id]
    assert tasks["B"].project_id == c.projects.find()[0].id


def break_it(mutate: Any) -> dict[str, Any]:
    d = full_doc()
    mutate(d)
    return d


PROBLEMS = [
    (
        lambda d: d["tasks"][0].update(due_date="31/12"),
        'tasks[0].due_date: "31/12" is not a YYYY-MM-DD date',
    ),
    (
        lambda d: d["tasks"][0].update(due_date="2026-02-30"),
        'tasks[0].due_date: "2026-02-30" is not a real calendar date',
    ),
    (lambda d: d["tasks"][0].update(status="Doing"), "tasks[0].status"),
    (lambda d: d["tasks"][0].update(colour="red"), "tasks[0].colour: unknown property"),
    (lambda d: d["tasks"][0].update(priority=7), "tasks[0].priority"),
    (
        lambda d: d["tasks"][0].update(project="Q1"),
        'tasks[0].project: no project with ref or name "Q1"',
    ),
    (
        lambda d: d["tasks"][1].update(depends_on=["nope"]),
        'tasks[1].depends_on[0]: unknown depends_on ref "nope"',
    ),
    (lambda d: d["tasks"][1].update(depends_on=["t2"]), "cannot depend on itself"),
    (lambda d: d["tasks"].append({"ref": "t1", "title": "Other"}), 'duplicate ref "t1"'),
    (lambda d: d["tasks"][0].pop("scheduled_date"), "planned without scheduled_date"),
    (lambda d: d["tasks"][0].update(repeat="whenever"), "tasks[0].repeat"),
    (lambda d: d["tasks"][1].update(completed_on="2026-01-01"), "tasks[1].completed_on"),
    (
        lambda d: (
            d["tasks"][1].update(depends_on=["t3"]) or d["tasks"][2].update(depends_on=["t2"])
        ),
        "dependency cycle",
    ),
    (lambda d: d["meetings"][0].update(start="2026-12-01 18:00"), "meetings[0].start"),
    (
        lambda d: d["notes"][0].update(project="zzz"),
        'notes[0].project: no project with ref or name "zzz"',
    ),
    (lambda d: d["projects"].append({"ref": "p2", "name": "garden"}), "is also the name of"),
    (lambda d: d.pop("source"), 'missing required property "source"'),
    (lambda d: d.update(version=2), "version: must be 1"),
]


@pytest.mark.parametrize(("mutate", "expected"), PROBLEMS)
def test_problems_are_reported_with_their_path_and_nothing_is_imported(
    tmp_path: Path,
    data: Path,
    capsys: pytest.CaptureFixture[str],
    mutate: Any,
    expected: str,
) -> None:
    f = write(tmp_path, "bad.json", break_it(mutate))
    assert run(data, f) == 1
    assert expected in capsys.readouterr().out
    assert run(data, f, "--apply") == 1
    assert counts(container(data)) == (0, 0, 0, 0, 0)
    assert not list(data.joinpath("backups").glob("*pre-import*"))


def test_unreadable_json_is_a_problem_not_a_crash(
    tmp_path: Path, data: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    bad = tmp_path / "x.json"
    bad.write_text('```json\n{"format": "ppos-import"}\n```', encoding="utf-8")
    assert run(data, str(bad)) == 1
    assert "is not valid JSON" in capsys.readouterr().out
    assert run(data, str(tmp_path / "missing.json")) == 1


def test_apply_refuses_with_pending_migrations(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    d = tmp_path / "old"
    (d / "db").mkdir(parents=True)
    conn = connect(d / "db" / "ppos.sqlite3")
    mig.upgrade(conn, mig.discover(DEFAULT_MIGRATIONS_DIR), target=5)
    conn.close()
    f = write(tmp_path, "a.json", full_doc())
    assert run(d, f) == 0  # a check still works
    assert "pending migrations" in capsys.readouterr().out
    assert run(d, f, "--apply") == 1
    assert "ppos migrate up" in capsys.readouterr().err
    assert not (d / "import").exists()


def test_apply_without_a_database_refuses(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    d = tmp_path / "fresh"
    assert run(d, write(tmp_path, "a.json", full_doc()), "--apply") == 1
    assert "ppos migrate up" in capsys.readouterr().err
    assert not (d / "db" / "ppos.sqlite3").exists()


def test_a_backup_is_written_before_the_import(tmp_path: Path, data: Path) -> None:
    c = container(data)
    c.tasks.create("Already here")
    assert run(data, write(tmp_path, "a.json", full_doc()), "--apply") == 0
    [backup] = list(data.joinpath("backups").glob("*pre-import*"))
    assert backup.stat().st_size > 0


def test_existing_items_are_never_modified(tmp_path: Path, data: Path) -> None:
    c = container(data)
    mine = c.tasks.create("Buy compost", notes="mine")  # same title: still not a match
    assert run(data, write(tmp_path, "a.json", full_doc()), "--apply") == 0
    assert container(data).tasks.get(mine.id).notes == "mine"
    titles = [
        t.title for t in container(data).tasks.find(TaskQuery(limit=100)) if t.parent_id is None
    ]
    assert titles.count("Buy compost") == 2


def test_ledger_is_private_and_keyed_by_source_section_and_ref(tmp_path: Path, data: Path) -> None:
    assert run(data, write(tmp_path, "a.json", full_doc()), "--apply") == 0
    ledger = data / "import" / "ledger.json"
    entries = json.loads(ledger.read_text(encoding="utf-8"))["entries"]
    assert set(entries["todoist"]) >= {"projects", "people", "tasks", "notes", "meetings"}
    assert set(entries["todoist"]["tasks"]) == {"t1", "t2", "t3"}
    if os.name == "posix":  # Windows has no POSIX permission bits
        assert ledger.stat().st_mode & 0o777 == 0o600
    # the same ref from another tool is a different item
    other = full_doc()
    other["source"] = "Trello"
    assert run(data, write(tmp_path, "b.json", other), "--apply") == 0
    assert (
        len([t for t in container(data).tasks.find(TaskQuery(limit=100)) if not t.parent_id]) == 6
    )


def test_schema_and_example_flags(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["import", "--schema"]) == 0
    captured = capsys.readouterr()
    assert json.loads(captured.out)["$id"].endswith("import.v1.json")
    assert "import.v1.json" in captured.err
    assert main(["import", "--example"]) == 0
    example = json.loads(capsys.readouterr().out)
    assert validate(SCHEMA, example) == []
    assert main(["import"]) == 2


def test_example_imports_cleanly(tmp_path: Path, data: Path) -> None:
    example = tmp_path / "example.json"
    example.write_text(
        (REPO_ROOT / "schemas" / "import.v1.example.json").read_text("utf-8"), "utf-8"
    )
    assert run(data, str(example), "--apply") == 0


def test_builtin_checker_agrees_with_jsonschema_when_available() -> None:
    jsonschema = pytest.importorskip("jsonschema")
    jsonschema.Draft202012Validator.check_schema(SCHEMA)
    bad = full_doc()
    bad["tasks"][0].update(priority=9, colour="x")
    expected = {e.json_path for e in jsonschema.Draft202012Validator(SCHEMA).iter_errors(bad)}
    ours = {p.path for p in validate(SCHEMA, bad)}
    assert len(ours) == len(expected) == 2


def fixture_files() -> list[Path]:
    return sorted(PROMPTS.glob("**/fixtures/*.expected.json"))


def test_every_prompt_fixture_is_valid_and_imports_cleanly(tmp_path: Path) -> None:
    files = fixture_files()
    assert len(files) >= 6, "each prompt folder ships 2-3 synthetic cases"
    for f in files:
        assert validate(SCHEMA, json.loads(f.read_text(encoding="utf-8"))) == [], f
    for f in files:  # each into its own, fresh data folder
        d = tmp_path / f"d-{f.parent.parent.name}-{f.stem}"
        assert main(["--data-dir", str(d), "migrate", "up", "--no-backup"]) == 0
        assert run(d, str(f), "--apply") == 0, f
        assert run(d, str(f)) == 0  # and a second look finds nothing new
    for kind in ("tasks", "notes", "meetings"):
        assert len([f for f in files if f.parent.parent.name == kind]) >= 2


def test_every_prompt_has_input_next_to_expected() -> None:
    for f in fixture_files():
        assert f.with_name(f.name.replace(".expected.json", ".input.txt")).is_file(), f


def test_prompts_have_front_matter_and_the_agent_prompt_names_the_schema() -> None:
    from ppos.ai.prompts import load_template

    for rel in ("tasks/v1.md", "tasks/v1.small.md", "notes/v1.md", "meetings/v1.md", "agent/v1.md"):
        t = load_template(REPO_ROOT / "prompts", f"14_migration/{rel}")
        for key in ("id", "version", "role", "objective", "allowed_sources", "output",
                    "constraints", "uncertainty", "provenance"):  # fmt: skip
            assert key in t.meta, (rel, key)
    agent = (PROMPTS / "agent" / "v1.md").read_text(encoding="utf-8")
    assert "schemas/import.v1.json" in agent and "ppos import --example" in agent
    assert "mode=ro" in agent and "--apply" in agent
    for folder in ("tasks", "notes", "meetings"):
        out = json.loads((PROMPTS / folder / "output.schema.json").read_text(encoding="utf-8"))
        assert (PROMPTS / folder / out["$ref"]).resolve() == (
            REPO_ROOT / "schemas" / "import.v1.json"
        )


def test_a_project_can_come_with_its_kind_and_next_step(tmp_path: Path, data: Path) -> None:
    fields = {"ref": "p9", "name": "Model", "kind": "ongoing", "next_step": "Read the log"}
    assert run(data, write(tmp_path, "k.json", doc(projects=[fields])), "--apply") == 0
    (made,) = container(data).projects.find()
    assert (made.kind.value, made.next_step) == ("ongoing", "Read the log")
