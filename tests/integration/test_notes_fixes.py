"""QA fixes for notes: conflicts, version windows, renames, vault round-trips, encodings."""

from __future__ import annotations

import io
import zipfile
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from ppos.application.notes import NoteService
from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container
from ppos.domain.notes import NoteKind
from ppos.domain.wikilinks import retarget_links
from ppos.infrastructure.extract import extract_pages, sniff
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ConflictError, ValidationError

PW = "correct horse battery"


def _zip(files: dict[str, str | bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for k, v in files.items():
            z.writestr(k, v)
    return buf.getvalue()


# ------------------------------------------------------------ optimistic concurrency
def test_stale_save_is_refused_and_fresh_save_goes_through(container: Container) -> None:
    n = container.notes
    note = n.create(title="Doc", body="base")
    assert note.rev == 0
    mine = n.update(note.id, {"body": "base + tab one"}, base_rev=note.rev)
    assert mine.rev == 1
    with pytest.raises(ConflictError, match="changed elsewhere"):
        n.update(note.id, {"body": "base + tab two"}, base_rev=note.rev)  # still based on rev 0
    assert n.get(note.id).body == "base + tab one"  # nothing was overwritten
    assert n.update(note.id, {"body": "merged"}, base_rev=mine.rev).body == "merged"
    assert n.update(note.id, {"tags": ["x"]}).tags == ["x"]  # callers that send no base still work


def test_rename_propagation_changes_the_revision_of_linking_notes(container: Container) -> None:
    n = container.notes
    target = n.create(title="Target", body="x")
    source = n.create(title="Source", body="see [[Target]]")
    open_in_other_pane = source.rev
    n.update(target.id, {"title": "Target renamed"})
    assert n.get(source.id).body == "see [[Target renamed]]"
    with pytest.raises(ConflictError):
        n.update(source.id, {"body": "see [[Target]] more"}, base_rev=open_in_other_pane)
    assert n.get(source.id).body == "see [[Target renamed]]"


def test_conflict_over_http_is_409(client: TestClient) -> None:
    note = client.post("/api/notes", json={"body": "one"}).json()
    ok = client.patch(f"/api/notes/{note['id']}", json={"body": "two", "base_rev": note["rev"]})
    assert ok.status_code == 200 and ok.json()["rev"] == note["rev"] + 1
    stale = client.patch(
        f"/api/notes/{note['id']}", json={"body": "three", "base_rev": note["rev"]}
    )
    assert stale.status_code == 409 and "changed elsewhere" in stale.json()["detail"]
    assert client.get(f"/api/notes/{note['id']}").json()["body"] == "two"


# ------------------------------------------------------------ versions
def test_save_version_closes_the_window_even_without_changes(
    container: Container, clock: FixedClock
) -> None:
    n = container.notes
    note = n.create(title="Draft", body="original text")
    clock.advance(seconds=10)  # well inside the 2 minute window
    n.update(note.id, {"body": "typed a bit more"})
    assert [v.version for v in n.versions(note.id)] == [2, 1]  # the creation text keeps version 1
    before = n.get(note.id)
    n.update(note.id, {}, force_snapshot=True)  # "save version" with nothing pending
    after = n.get(note.id)
    assert (after.rev, after.updated_at) == (before.rev, before.updated_at)  # nothing was rewritten
    clock.advance(seconds=5)
    n.update(note.id, {"body": "Replaced."})  # e.g. an accepted AI rewrite
    versions = {v.version: v.body for v in n.versions(note.id)}
    assert versions == {1: "original text", 2: "typed a bit more", 3: "Replaced."}


def test_snapshot_flag_over_http_creates_a_version(client: TestClient) -> None:
    note = client.post("/api/notes", json={"body": "before"}).json()
    client.patch(f"/api/notes/{note['id']}", json={"body": "before, edited"})
    assert client.patch(f"/api/notes/{note['id']}", json={"snapshot": True}).status_code == 200
    client.patch(f"/api/notes/{note['id']}", json={"body": "after"})
    versions = client.get(f"/api/notes/{note['id']}/versions").json()
    assert [(v["version"], v["body"]) for v in versions] == [
        (3, "after"),
        (2, "before, edited"),
        (1, "before"),
    ]


# ------------------------------------------------------------ renames
def test_rename_never_merges_links_into_another_note(container: Container) -> None:
    n = container.notes
    plan = n.create(title="PlanX", body="a")
    plan_b = n.create(title="PlanX B", body="b")
    linker = n.create(title="Linker", body="One [[PlanX]] and two [[PlanX B]]")
    # an intermediate title that equals another note's title must not rewrite anything
    n.update(plan_b.id, {"title": "PlanX"})
    assert n.get(linker.id).body == "One [[PlanX]] and two [[PlanX B]]"
    n.update(plan_b.id, {"title": "PlanX B"})
    # one commit original -> final rewrites exactly the link that pointed at the original
    done = n.update(plan_b.id, {"title": "PlanX C"})
    assert done.links_updated == 1
    assert n.get(linker.id).body == "One [[PlanX]] and two [[PlanX C]]"
    assert n.get(plan.id).title == "PlanX"


def test_title_can_be_saved_without_rewriting_links(container: Container) -> None:
    n = container.notes
    target = n.create(title="Alpha", body="x")
    src = n.create(title="S", body="[[Alpha]]")
    n.update(target.id, {"title": "Alpha 2"}, propagate_links=False)
    assert n.get(src.id).body == "[[Alpha]]"


def test_rename_keeps_escaped_pipe_in_table_cells(container: Container) -> None:
    n = container.notes
    t = n.create(title="Meeting notes", body="x")
    s = n.create(title="Table", body="| a | [[Meeting notes\\|mtg]] |\n| - | - |")
    n.update(t.id, {"title": "Standups"})
    assert n.get(s.id).body == "| a | [[Standups\\|mtg]] |\n| - | - |"


# ------------------------------------------------------------ locking
def test_relocking_removes_text_from_search_and_assistant_sources(container: Container) -> None:
    n, locks = container.notes, container.locks
    locks.setup(PW)
    note = n.create(title="Plan", body="the zebracorn budget is 12k")
    assert container.search("zebracorn")
    n.lock(note.id)
    assert not container.search("zebracorn")
    n.update(note.id, {"body": "the zebracorn budget is 15k, quokkaflux added"})  # edited unlocked
    assert not container.search("quokkaflux") and not container.search("zebracorn")
    n.remove_lock(note.id)
    assert container.search("quokkaflux")
    n.lock(note.id)
    assert not container.search("quokkaflux")
    locks.lock()
    sources, _ = container.assistant.search("zebracorn budget")
    assert all(s.title != "Plan" for s in sources)


# ------------------------------------------------------------ template time zone
def test_template_time_uses_the_workspace_clock(container: Container, clock: FixedClock) -> None:
    class Zoned(FixedClock):
        def local_now(self) -> datetime:
            return self.now().astimezone(timezone(timedelta(hours=1)))

    zoned = Zoned(clock.now())
    svc = NoteService(container.uow, zoned, timedelta(seconds=120), container.locks)
    tpl = svc.create(title="T", body="at {{time}}", kind=NoteKind.TEMPLATE)
    made = svc.from_template(tpl.id, "Made")
    assert made.body == "at 10:00"  # 09:00 UTC is 10:00 at +01:00


# ------------------------------------------------------------ vault
def test_import_updates_by_ppos_id_instead_of_duplicating(container: Container) -> None:
    n, v = container.notes, container.vault
    a = n.create(title="Retro", body="first draft [[Other]]", tags=["team"])
    n.create(title="Other", body="o")
    exported = zipfile.ZipFile(io.BytesIO(v.export_zip()))
    path = next(p for p in exported.namelist() if p.endswith("Retro.md"))
    edited = exported.read(path).decode().replace("first draft", "edited elsewhere")
    r = v.import_files("v.zip", _zip({path: edited}))
    assert r.updated == ["Retro"] and not r.created
    got = n.get(a.id)
    assert got.body.startswith("edited elsewhere") and got.tags == ["team"]
    assert len(n.versions(a.id)) == 2  # the old text is still in History
    again = v.import_files("v.zip", _zip({path: edited}))
    assert again.skipped == ["Retro"] and not again.updated
    assert len(container.notes.find(NoteQuery(limit=100))) == 2


def test_import_aliases_inline_tags_duplicates_and_attachments(container: Container) -> None:
    n, v = container.notes, container.vault
    r = v.import_files(
        "v.zip",
        _zip(
            {
                "Projects/Meeting notes.md": (
                    "Weekly sync #team/sync and #2024 but not C#.\n\n```\n#nope\n```"
                ),
                "Meeting notes.md": "A different note with the same title",
                "People/Robert.md": "---\naliases: [Bob, Rob]\ncssclass: wide\n---\nhi",
                "Linker.md": "Ask [[Bob]] and ![[diagram.png]] and [[Rob|him]]",
                "attachments/shot.png": b"\x89PNG\r\n",
                ".obsidian/app.json": "{}",
            }
        ),
    )
    assert r.attachments_skipped == 1 and not r.errors
    assert len(r.renamed) == 1 and "Meeting notes" in r.renamed[0]
    titles = {x.title: x for x in n.find(NoteQuery(limit=100))}
    assert {"Meeting notes", "Meeting notes (2)", "Robert", "Linker"} <= set(titles)
    assert titles["Meeting notes"].tags == ["team/sync"] or titles["Meeting notes (2)"].tags == [
        "team/sync"
    ]
    linker = n.get(titles["Linker"].id).body
    assert (
        "[[Robert|Bob]]" in linker and "[[Robert|him]]" in linker and "![[diagram.png]]" in linker
    )
    assert "cssclass: wide" in n.get(titles["Robert"].id).body  # unmodelled front matter is kept


def test_export_links_point_at_the_exported_file_names(container: Container) -> None:
    n = container.notes
    n.create(title="Notes: Mixture-of-Experts routing", body="moe")
    n.create(title="Same", body="one")
    n.create(title="Same", body="two")
    n.create(
        title="Index", body="[[Notes: Mixture-of-Experts routing]] and [[Same|dup]] and [[Missing]]"
    )
    z = zipfile.ZipFile(io.BytesIO(container.vault.export_zip()))
    index = z.read("Notes/Index.md").decode()
    assert "[[Notes Mixture-of-Experts routing|Notes: Mixture-of-Experts routing]]" in index
    assert "[[Missing]]" in index  # unresolved links stay as written
    moe = z.read("Notes/Notes Mixture-of-Experts routing.md").decode()
    assert 'aliases:\n  - "Notes: Mixture-of-Experts routing"' in moe
    # re-importing the export resolves the file-name links back to the titles
    fresh = container.vault.import_files(
        "again.zip", _zip({k: z.read(k) for k in z.namelist() if k.endswith(".md")})
    )
    assert not fresh.errors


def test_retarget_links_in_tables_uses_an_escaped_pipe() -> None:
    out = retarget_links("| a | [[Old]] |", lambda t: "New" if t == "Old" else None)
    assert out == "| a | [[New\\|Old]] |"
    assert retarget_links("`[[Old]]`", lambda t: "New") == "`[[Old]]`"  # code is left alone


# ------------------------------------------------------------ encodings
def test_windows_1252_text_is_accepted() -> None:
    data = "Café crème brûlée — “quoted”".encode("cp1252")
    assert sniff("latin1.txt", data) == "text/plain"
    assert extract_pages("text/plain", data)[0].text == "Café crème brûlée — “quoted”"
    utf16 = "naïve".encode("utf-16")
    assert extract_pages("text/plain", utf16)[0].text == "naïve"
    with pytest.raises(ValidationError, match="unsupported"):
        sniff("tool.exe", bytes([0x4D, 0x5A, 0, 1, 2, 3, 0, 0]))


def test_markdown_file_in_cp1252_imports(container: Container) -> None:
    r = container.vault.import_files("Café.md", "Crème brûlée".encode("cp1252"))
    assert r.created == ["Café"] and not r.errors
