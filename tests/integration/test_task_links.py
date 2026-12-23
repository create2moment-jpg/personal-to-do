"""Lines of notes tied to tasks (B-120): the states, the notes of a task, exports and imports."""

import io
import zipfile

from fastapi.testclient import TestClient

from ppos.application.note_content import ContentMove
from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container
from ppos.domain.tasks import TaskStatus
from ppos.shared.clock import FixedClock


def _line(task_id: str, box: str = " ") -> str:
    return f"- [{box}] Send figures to Ana [task](#/task/{task_id})"


def _exported(container: Container, title: str) -> str:
    z = zipfile.ZipFile(io.BytesIO(container.vault.export_zip()))
    return z.read(f"Inbox/{title}.md").decode()


def test_the_state_of_a_tied_task_follows_it(container: Container) -> None:
    t = container.tasks.create("Send figures to Ana")
    assert container.task_links.refs([t.id, "gone"])[0].status == TaskStatus.BACKLOG
    container.tasks.move(t.id, status=TaskStatus.DONE)
    (ref,) = container.task_links.refs([t.id])
    assert (ref.status, ref.task_id, ref.deleted_at) == (TaskStatus.DONE, t.id, None)
    container.tasks.delete(t.id)
    assert container.task_links.refs([t.id])[0].deleted_at is not None
    container.tasks.purge(t.id)
    assert container.task_links.refs([t.id]) == []


def test_a_repeating_task_shows_the_present_one(container: Container, clock: FixedClock) -> None:
    t = container.tasks.create(
        "Water plants", scheduled_date=clock.today(), recurrence="FREQ=DAILY"
    )
    container.tasks.move(t.id, status=TaskStatus.DONE)
    (ref,) = container.task_links.refs([t.id])
    assert ref.task_id != t.id and ref.status == TaskStatus.PLANNED
    n = container.notes.create("Routine", _line(t.id))
    assert [x.note_id for x in container.task_links.notes_of(ref.task_id)] == [n.id]
    # the next one thrown away: the line stays with the one that was done, not with the trash
    container.tasks.delete(ref.task_id)
    (ref,) = container.task_links.refs([t.id])
    assert (ref.task_id, ref.status, ref.deleted_at) == (t.id, TaskStatus.DONE, None)


def test_the_notes_of_a_task(container: Container) -> None:
    t = container.tasks.create("Send figures to Ana")
    n = container.notes.create("Call", f"# Call\n\n{_line(t.id)}\n")
    container.notes.create("Code", f"```\n{_line(t.id)}\n```\n")  # just letters there
    (found,) = container.task_links.notes_of(t.id)
    assert (found.note_id, found.title, found.line) == (n.id, "Call", "Send figures to Ana")
    container.notes.delete(n.id)
    assert container.task_links.notes_of(t.id) == []
    container.notes.restore_deleted(n.id)
    assert len(container.task_links.notes_of(t.id)) == 1


def test_a_locked_note_is_not_read(container: Container) -> None:
    t = container.tasks.create("Secret")
    n = container.notes.create("Private", _line(t.id))
    container.locks.setup("correct horse battery")
    container.notes.lock(n.id)
    assert container.task_links.notes_of(t.id) == []


def test_export_ticks_the_box_and_import_keeps_the_tie(
    container: Container, clock: FixedClock
) -> None:
    t = container.tasks.create("Send figures to Ana")
    n = container.notes.create("Call", f"Agreed:\n\n{_line(t.id)}\n- [ ] not tied\n")
    clock.advance(minutes=5)
    container.tasks.move(t.id, status=TaskStatus.DONE)
    text = _exported(container, "Call")
    assert _line(t.id, "x") in text and "- [ ] not tied" in text
    assert container.notes.get(n.id).body == n.body  # the export wrote nothing
    result = container.vault.import_files("v.zip", container.vault.export_zip())
    assert result.created == [] and result.updated == [] and result.kept_local == []
    assert container.notes.get(n.id).body == n.body
    # into another workspace's note the tie comes with the text
    container.notes.delete(n.id)
    container.notes.purge_deleted(n.id)
    container.vault.import_files("call.md", text.encode())
    (made,) = [x for x in container.notes.find(NoteQuery()) if x.title == "Call"]
    assert f"](#/task/{t.id})" in made.body
    assert [x.note_id for x in container.task_links.notes_of(t.id)] == [made.id]


def test_a_deleted_task_gives_its_last_state_until_the_note_is_saved(
    container: Container, clock: FixedClock
) -> None:
    t = container.tasks.create("Send figures to Ana")
    n = container.notes.create("Call", _line(t.id))
    clock.advance(minutes=5)
    container.tasks.move(t.id, status=TaskStatus.DONE)
    container.tasks.delete(t.id)
    assert _line(t.id, "x") in _exported(container, "Call")
    clock.advance(minutes=5)
    container.notes.update(n.id, {"body": _line(t.id) + "\n\nmore"})  # the owner's own letter now
    assert _line(t.id, " ") in _exported(container, "Call")


def test_task_link_api(client: TestClient) -> None:
    t = client.post("/api/tasks", json={"title": "Send figures"}).json()
    n = client.post("/api/notes", json={"title": "Call", "body": _line(t["id"])}).json()
    (ref,) = client.get(f"/api/tasks/refs?ids={t['id']},nothing").json()
    assert ref["id"] == t["id"] and ref["status"] == "backlog"
    (found,) = client.get(f"/api/tasks/{t['id']}/notes").json()
    assert found == {
        "note_id": n["id"],
        "title": "Call",
        "line": "Send figures to Ana",
        "link_id": t["id"],
    }
    assert client.get("/api/notes").json()[0]["preview"] == "Send figures to Ana"
    assert client.patch(f"/api/tasks/{t['id']}", json={"status": "done"}).status_code == 200
    assert client.get(f"/api/notes/{n['id']}").json()["rev"] == n["rev"]  # the note is not touched


def test_the_tie_stays_with_the_text(container: Container) -> None:
    """Restore, rename and a move to another note: the link is text and goes where the text goes."""
    t = container.tasks.create("Send figures to Ana")
    a = container.notes.create("Call", f"before\n\n{_line(t.id)}\n")
    container.notes.update(a.id, {"body": "before\n"}, force_snapshot=True)
    assert container.task_links.notes_of(t.id) == []
    a = container.notes.restore(a.id, 1)
    assert [x.note_id for x in container.task_links.notes_of(t.id)] == [a.id]
    a = container.notes.update(a.id, {"title": "Weekly call"})
    assert container.task_links.notes_of(t.id)[0].title == "Weekly call"
    moved = container.note_content.move(
        ContentMove(a.id, a.rev, _line(t.id), "before\n", title="Follow up", key="k1")
    )
    assert [x.note_id for x in container.task_links.notes_of(t.id)] == [moved.target.id]


def test_a_foreign_tick_counts_without_a_living_task(container: Container) -> None:
    t = container.tasks.create("Send figures to Ana")
    note = container.notes.create("Call", _line(t.id) + "\n")
    ticked = io.BytesIO()
    with (
        zipfile.ZipFile(io.BytesIO(container.vault.export_zip())) as old,
        zipfile.ZipFile(ticked, "w") as new,
    ):
        for name in old.namelist():
            new.writestr(name, old.read(name).replace(b"- [ ]", b"- [x]"))

    def skipped() -> list[str]:
        return container.vault.import_files("vault.zip", ticked.getvalue(), dry_run=True).skipped

    assert skipped() == ["Call"]  # the task lives: its box is its own business
    container.tasks.delete(t.id)
    assert skipped() == []
    container.tasks.purge(t.id)
    assert skipped() == []
    assert container.notes.get(note.id).body == _line(t.id) + "\n"


def test_export_and_import_leave_an_untied_box_above_a_block(container: Container) -> None:
    t = container.tasks.create("Done")
    container.tasks.move(t.id, status=TaskStatus.DONE)
    belows = ["---", "***", "___", "<div>"]
    for n, below in enumerate(belows):
        container.notes.create(f"Rule {n}", f"- [ ] a\n{below}\n[task](#/task/{t.id})\n")
    container.notes.create("Quote", f"- [ ] a\n> quote [task](#/task/{t.id})\n")
    titles = [*(f"Rule {n}" for n in range(len(belows))), "Quote"]
    for title in titles:
        assert "- [ ] a" in _exported(container, title), title
    ticked = io.BytesIO()
    with (
        zipfile.ZipFile(io.BytesIO(container.vault.export_zip())) as old,
        zipfile.ZipFile(ticked, "w") as new,
    ):
        for name in old.namelist():
            new.writestr(name, old.read(name).replace(b"- [ ]", b"- [x]"))
    result = container.vault.import_files("vault.zip", ticked.getvalue(), dry_run=True)
    assert result.skipped == []
