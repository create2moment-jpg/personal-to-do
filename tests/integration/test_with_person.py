"""Handed over (B-180, step 1): a task can be with somebody, and stays the owner's."""

from __future__ import annotations

import json
from datetime import timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from ppos.application.ports import TaskQuery
from ppos.bootstrap import Container, build_container
from ppos.cli import main
from ppos.domain.tasks import TaskStatus
from ppos.infrastructure.config import Settings
from ppos.infrastructure.export_rows import ExportRows
from ppos.shared.clock import FixedClock
from ppos.shared.errors import NotFoundError


def _person(c: Container, name: str) -> str:
    return c.people.add(name).person.id


def test_since_when_is_the_handover_to_the_one_who_has_it(
    container: Container, clock: FixedClock
) -> None:
    c = container
    sam, ana = _person(c, "Sam Miller"), _person(c, "Ana")
    t = c.tasks.create("Draft the ADR")
    assert (t.with_person_id, t.with_since) == (None, None)
    first = clock.now()
    t = c.tasks.update(t.id, {"with_person_id": sam})
    assert t.with_since == first
    clock.advance(days=3)
    assert c.tasks.update(t.id, {"with_person_id": sam, "title": "Draft ADR"}).with_since == first
    assert c.tasks.update(t.id, {"with_person_id": ana}).with_since == clock.now()
    # Undo of that handover: back to Sam, since when he had it
    undone = c.tasks.update(t.id, {"with_person_id": sam, "with_since": first})
    assert (undone.with_person_id, undone.with_since) == (sam, first)
    gone = c.tasks.update(t.id, {"with_person_id": None})
    assert (gone.with_person_id, gone.with_since) == (None, None)
    with pytest.raises(NotFoundError):
        c.tasks.update(t.id, {"with_person_id": "nobody"})


def test_it_stays_the_owners_task_in_lists_and_counts(container: Container) -> None:
    c = container
    sam = _person(c, "Sam")
    c.tasks.create("Mine alone", scheduled_date=c.clock.today())
    c.tasks.create("With Sam", scheduled_date=c.clock.today(), with_person_id=sam)
    today = TaskQuery(scheduled_date=c.clock.today())
    assert c.tasks.count(today) == 2
    assert [t.title for t in c.tasks.find(TaskQuery(with_somebody=True))] == ["With Sam"]
    assert [t.title for t in c.tasks.find(TaskQuery(with_person_id=sam))] == ["With Sam"]


def test_a_person_deleted_and_brought_back(container: Container) -> None:
    c = container
    sam = _person(c, "Sam")
    t = c.tasks.create("Handed", with_person_id=sam)
    token = c.meetings.forget_person(sam)
    assert c.tasks.get(t.id).with_person_id is None
    c.meetings.undo_forget_person(token)
    back = c.tasks.get(t.id)
    assert (back.with_person_id, back.with_since) == (sam, t.with_since)


def test_a_repeating_task_stays_with_them(container: Container) -> None:
    c = container
    sam = _person(c, "Sam")
    t = c.tasks.create(
        "Weekly check", scheduled_date=c.clock.today(), recurrence="FREQ=WEEKLY", with_person_id=sam
    )
    c.tasks.move(t.id, status=TaskStatus.DONE)
    (nxt,) = c.tasks.find(TaskQuery(statuses=(TaskStatus.PLANNED,)))
    assert (nxt.with_person_id, nxt.with_since) == (sam, t.with_since)


def test_the_persons_page_late_first_then_the_done_of_the_last_weeks(
    container: Container, clock: FixedClock
) -> None:
    c = container
    sam = _person(c, "Sam")
    old = c.tasks.create("Handed long ago", with_person_id=sam)
    clock.advance(days=40)
    c.tasks.move(c.tasks.create("Finished then", with_person_id=sam).id, status=TaskStatus.DONE)
    clock.advance(days=40)
    c.tasks.create("Handed now", with_person_id=sam)
    c.tasks.create("Late one", with_person_id=sam, due_date=c.clock.today() - timedelta(days=1))
    c.tasks.move(c.tasks.create("Just finished", with_person_id=sam).id, status=TaskStatus.DONE)
    d = c.people.detail(sam)
    assert [t.title for t in d.handed] == ["Late one", old.title, "Handed now"]
    assert [t.title for t in d.handed_done] == ["Just finished"]


@pytest.mark.parametrize(
    ("text", "title", "who"),
    [
        ("Draft the ADR with:Sam_Miller", "Draft the ADR", "Sam Miller"),
        ("Draft the ADR with:sam-miller @today", "Draft the ADR", "Sam Miller"),
        ("Draft the ADR with:Ana", "Draft the ADR", "Ana Lee"),
        ("Lunch with Ana", "Lunch with Ana", None),
        ("Draft the ADR with:Sam", "Draft the ADR with:Sam", None),  # two of them
        ("Draft the ADR with:Zed", "Draft the ADR with:Zed", None),  # nobody
    ],
)
def test_quick_capture_never_guesses_and_drops_nothing(
    container: Container, text: str, title: str, who: str | None
) -> None:
    c = container
    ids = {n: _person(c, n) for n in ("Sam Miller", "Sam Lee", "Ana Lee")}
    out = c.capture.capture(text)
    assert out.task is not None
    assert out.task.title == title
    assert out.task.with_person_id == (ids[who] if who else None)
    parsed, _ = c.capture.preview(text)
    assert parsed.with_name == who
    if text.split()[-1] == "with:Sam":
        assert sorted(parsed.with_choices) == ["Sam Lee", "Sam Miller"]
        assert out.warnings and "2 people" in out.warnings[0]
    if "Zed" in text:
        assert parsed.with_choices == [] and "nobody called" in (out.warnings or [""])[0]


def test_a_note_line_keeps_with_as_words(container: Container) -> None:
    _person(container, "Sam")
    out = container.capture.capture("note: ask with:Sam about it")
    assert out.note is not None and "with:Sam" in out.note.body


def test_over_the_api(client: TestClient) -> None:
    sam = client.post("/api/people-overview", json={"name": "Sam"}).json()["id"]
    t = client.post("/api/tasks", json={"title": "Over", "with_person_id": sam}).json()
    assert t["with_person_id"] == sam and t["with_since"]
    assert [x["id"] for x in client.get("/api/tasks?with_somebody=true").json()] == [t["id"]]
    assert client.get("/api/tasks/count?with_somebody=true").json() == {"total": 1}
    assert [x["id"] for x in client.get(f"/api/people-overview/{sam}").json()["handed"]] == [
        t["id"]
    ]
    off = client.patch(f"/api/tasks/{t['id']}", json={"with_person_id": None}).json()
    assert off["with_person_id"] is None
    preview = client.post("/api/capture/preview", json={"text": "x with:Sam"}).json()
    assert (preview["with_name"], preview["with_token"]) == ("Sam", "with:Sam")


def test_search_finds_what_is_with_a_person(container: Container) -> None:
    c = container
    sam = _person(c, "Sam")
    t = c.tasks.create("Quarterly numbers", with_person_id=sam)
    c.tasks.create("Quarterly other")
    assert [h.entity_id for h in c.search("quarterly person:sam")] == [t.id]


def test_export_and_import_know_it(tmp_path: Path) -> None:
    data = tmp_path / "data"
    assert main(["--data-dir", str(data), "migrate", "up", "--no-backup"]) == 0
    doc = {
        "format": "ppos-import",
        "version": 1,
        "source": "old",
        "tasks": [{"ref": "t1", "title": "Handed", "with": "Sam"}],
    }
    path = tmp_path / "a.json"
    path.write_text(json.dumps(doc), encoding="utf-8")
    assert main(["--data-dir", str(data), "import", str(path), "--apply"]) == 0
    c = build_container(Settings(local_data_dir=data))
    (task,) = c.tasks.find(TaskQuery(with_somebody=True))
    assert [p.name for p in c.meetings.people()] == ["Sam"] and task.with_since
    sheet = next(
        t
        for t in ExportRows(c.settings.db_path, c.settings.local_data_dir)
        .read(timezone.utc, False)
        .tables
        if t.name == "tasks"
    )
    row = sheet.rows[0]
    assert row[sheet.columns.index("With")] == "Sam" and row[sheet.columns.index("With since")]


@pytest.mark.parametrize(
    ("said", "model", "line"),
    [
        (
            "draft the plan with:Sam_Miller",
            "Draft the plan @fri",
            "Draft the plan @fri with:Sam_Miller",
        ),
        # the model never sees who has it, and cannot set or change it
        ("draft the plan with:Sam", "Draft the plan with:Ana", "Draft the plan with:Sam"),
        ("draft the plan", "Draft the plan with:Ana", "Draft the plan"),
    ],
)
def test_understand_keeps_who_has_it(
    container: Container, monkeypatch: pytest.MonkeyPatch, said: str, model: str, line: str
) -> None:
    c = container
    seen: list[str] = []

    def run(_template: str, values: dict[str, str]) -> tuple[str, str, str, None]:
        seen.append(values["text"])
        return model, "a model", "a template", None

    monkeypatch.setattr(c.assistant, "_run", run)
    monkeypatch.setattr(c.assistant, "_ai", SimpleNamespace(name="local"))
    assert c.assistant.capture_line(said)[0] == line
    assert seen == ["draft the plan"]


def test_the_first_unknown_with_is_said_also_when_a_second_follows(container: Container) -> None:
    for name in ("Sam Roy", "Ana Lee"):
        container.people.add(name)
    out = container.capture.capture("Draft it with:Zed with:Ana")
    assert out.task is not None and out.task.title == "Draft it with:Zed with:Ana"
    assert out.task.with_person_id is None
    assert any("nobody called “Zed”" in w for w in out.warnings)
