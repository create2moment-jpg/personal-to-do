from __future__ import annotations

from dataclasses import replace
from datetime import date, datetime
from typing import Any, Literal

from fastapi import APIRouter, Query, Request, Response, status
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from ppos.application.note_content import (
    ContentAdded,
    ContentMove,
    ContentMoved,
    ContentUndo,
    Outline,
    Step,
)
from ppos.application.vault import MAX_IMPORT, TOO_LARGE_TO_IMPORT
from ppos.domain.boards import MAX_IMAGE
from ppos.domain.note_homes import NoteSort
from ppos.domain.notes import EntityType
from ppos.domain.pictures import FOLDERS, MAX_FILE_BYTES, Picture
from ppos.infrastructure.backup import staging
from ppos.shared.errors import ValidationError
from ppos_api.answers import declared
from ppos_api.answers.notes import (
    NoteConnectionsOut,
    NoteFileOut,
    NoteGraphOut,
    NotesImportedOut,
    NoteTagOut,
    NoteTitleOut,
    NoteTrashOut,
    TrashEmptiedOut,
)
from ppos_api.deps import ContainerDep, WorkspaceDep
from ppos_api.pictures import forget_cached_pictures, picture
from ppos_api.routes.note_homes import ListFilter
from ppos_api.schemas import (
    LinkCreate,
    LinkOut,
    NoteCreate,
    NoteOut,
    NoteSummaryOut,
    NoteUpdate,
    NoteVersionOut,
    Out,
)

router = APIRouter(tags=["notes"])


@router.get("/api/notes", response_model=list[NoteSummaryOut])
def list_notes(
    response: Response,
    c: ContainerDep,
    f: ListFilter,
    note_date: date | None = None,
    q: str | None = Query(default=None, max_length=200, description="in the title only"),
    hide_archived: bool = False,
    sort: NoteSort = NoteSort.UPDATED,
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
) -> list[NoteSummaryOut]:
    """One page of notes (starred first, then by ``sort``) with the start of their text.
    ``X-Total-Count`` is every match, so a list can say how many notes there are and page on."""
    query = replace(
        c.note_homes.query(f, hide_archived=hide_archived, sort=sort, limit=limit, offset=offset),
        note_date=note_date,
        title_contains=q.strip() if q and q.strip() else None,
    )
    notes, total = c.notes.page(query)
    response.headers["X-Total-Count"] = str(total)
    return [NoteSummaryOut.model_validate(n) for n in notes]


@router.post("/api/notes", response_model=NoteOut, status_code=status.HTTP_201_CREATED)
def create_note(body: NoteCreate, c: ContainerDep) -> NoteOut:
    data = body.model_dump()
    label = data.pop("copy_label")
    key = data.pop("client_key")
    if label:
        return NoteOut.model_validate(
            c.notes.create_copy(data.pop("title"), label, data.pop("body"), client_key=key, **data)
        )
    title, text = data.pop("title"), data.pop("body")
    if key:
        return NoteOut.model_validate(c.notes.create_once(key, title, text, **data))
    return NoteOut.model_validate(c.notes.create(title, text, **data))


@router.get("/api/notes/export.zip")
def export_vault(c: ContainerDep) -> Response:
    """All notes as an Obsidian-compatible Markdown vault (zip)."""
    data, locked, trouble = c.vault.export_zip_checked()
    return Response(
        content=data,
        media_type="application/zip",
        headers={
            "Content-Disposition": 'attachment; filename="personal-os-notes.zip"',
            "X-Locked-Notes-Skipped": str(locked),  # locked notes stay encrypted: not in the zip
            "Access-Control-Expose-Headers": "X-Locked-Notes-Skipped, X-Import-Limit",
            **({"X-Import-Limit": trouble} if trouble else {}),
        },
    )


@router.post("/api/notes/import", responses=declared(NotesImportedOut))
async def import_vault(
    request: Request,
    c: ContainerDep,
    ws: WorkspaceDep,
    filename: str = "notes.zip",
    dry_run: bool = False,
    newer: str = "keep",
) -> dict[str, Any]:
    """Import an Obsidian vault (.zip) or a single .md file.

    Notes that carry a ``ppos_id`` of an existing note update it (history kept) unless they were
    edited here after the file was exported (``newer``: keep / copy / overwrite); identical notes
    are skipped; a title that is taken gets a numeric suffix. ``dry_run`` only reports.
    """
    if int(request.headers.get("content-length") or 0) > MAX_IMPORT:
        raise ValidationError(TOO_LARGE_TO_IMPORT)
    with staging(ws.settings, "upload") as tmp:  # to disk as it comes: an export can be large
        path = tmp / "import.bin"
        size = 0
        with path.open("wb") as fh:
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_IMPORT:
                    raise ValidationError(TOO_LARGE_TO_IMPORT)
                fh.write(chunk)
        r = await run_in_threadpool(
            lambda: c.vault.import_files(filename, path, dry_run=dry_run, newer=newer)
        )  # keep the server responsive
    return {
        "created": r.created,
        "updated": r.updated,
        "skipped": r.skipped,
        "renamed": r.renamed,
        "values": r.values,
        "kept_local": r.kept_local,
        "conflicts": r.conflicts,
        "errors": r.errors,
        "places": r.places,
        "attachments_skipped": r.attachments_skipped,
        "attachments_imported": r.attachments_imported,
        "dry_run": r.dry_run,
    }


async def _body(request: Request, limit: int, too_large: str) -> bytes:
    """The body, stopped as soon as it passes ``limit``: it need not say its length."""
    if int(request.headers.get("content-length") or 0) > limit:
        raise ValidationError(too_large)
    parts, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > limit:
            raise ValidationError(too_large)
        parts.append(chunk)
    return b"".join(parts)


@router.post("/api/notes/attachments", responses=declared(NoteFileOut))
async def upload_attachment(
    request: Request,
    c: ContainerDep,
    note_id: str | None = None,
    filename: str | None = Query(default=None, min_length=1, max_length=255),
    upload: str = Query(default="", max_length=64),
) -> dict[str, str]:
    """Store a picture pasted or dropped into a note (PNG, JPEG, GIF, WebP; type from the bytes),
    or, with ``filename``, any file to keep with it (50 MB at most; only the name's ending counts).

    ``note_id``: the note it goes into. For a locked one it is stored encrypted only (423 while
    the lock is closed)."""
    if filename is None:
        data = await _body(request, MAX_IMAGE, "images up to 10 MB are supported")
    else:
        data = await _body(request, MAX_FILE_BYTES, "files up to 50 MB can be kept with a note")
    if filename is None:
        name = await run_in_threadpool(c.notes.save_attachment, data, note_id, upload)
    else:
        name = await run_in_threadpool(c.notes.save_file, filename, data, note_id)
    return {"name": name, "url": f"/api/notes/files/{name}"}


@router.get("/api/notes/files/{name}")
def note_file(name: str, request: Request, c: ContainerDep) -> Response:
    """A picture in a note (served as an image) or a file kept with it (served to be saved)."""
    return picture(request, c, Picture(FOLDERS["notes"], name), c.notes.attachment)


@router.get("/api/notes/trash", responses=declared(NoteTrashOut))
def deleted_notes(
    c: ContainerDep,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    ids: str | None = Query(default=None, description="only these notes (comma-separated)"),
) -> dict[str, Any]:
    """Deleted notes, newest first, one page at a time (restorable until you empty the trash)."""
    wanted = [i for i in ids.split(",") if i][:200] if ids is not None else None
    return {
        "items": c.notes.trashed(limit, offset, wanted),
        "total": c.notes.trash_count(),
        "snapshot": c.clock.now().isoformat(),
    }


@router.delete("/api/notes/trash", responses=declared(TrashEmptiedOut))
def empty_note_trash(
    c: ContainerDep,
    until: str = Query(description="the list's ``snapshot``: nothing deleted later is removed"),
    expect: int = Query(description="the list's ``total``"),
) -> dict[str, int]:
    """Delete the notes the list showed for good. 409, and nothing is removed, when the trash no
    longer holds exactly ``expect`` notes deleted at or before ``until``; ``skipped`` counts notes
    deleted after the list was made, which stay."""
    return c.notes.empty_trash(until, expect)


@router.post("/api/notes/trash/{note_id}/restore", response_model=NoteOut)
def restore_deleted_note(note_id: str, c: ContainerDep) -> NoteOut:
    return NoteOut.model_validate(c.notes.restore_deleted(note_id))


@router.delete("/api/notes/trash/{note_id}", status_code=status.HTTP_204_NO_CONTENT)
def purge_deleted_note(
    note_id: str, c: ContainerDep, deleted_at: str | None = Query(default=None)
) -> Response:
    c.notes.purge_deleted(note_id, deleted_at)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/api/notes/tags", responses=declared(list[NoteTagOut]))
def note_tags(c: ContainerDep) -> list[dict[str, Any]]:
    """All tags on notes, with counts (most used first)."""
    return c.notes.tags()


@router.put("/api/notes/{note_id}/star", response_model=NoteOut)
def star_note(note_id: str, c: ContainerDep) -> NoteOut:
    return NoteOut.model_validate(c.notes.star(note_id, True))


@router.delete("/api/notes/{note_id}/star", response_model=NoteOut)
def unstar_note(note_id: str, c: ContainerDep) -> NoteOut:
    return NoteOut.model_validate(c.notes.star(note_id, False))


class OpenTaskOut(Out):
    id: str
    task_id: str
    title: str
    status: str
    scheduled_date: date | None


class OpenPointOut(Out):
    position: int
    digest: str
    heading: str
    text: str
    task: OpenTaskOut | None
    people: list[str]


class NotePointsOut(Out):
    note_id: str
    title: str
    rev: int
    updated_at: str
    project_id: str | None
    points: list[OpenPointOut]


class OpenPointsOut(Out):
    notes: list[NotePointsOut]
    people: dict[str, str]
    projects: dict[str, str]


class PointRef(BaseModel):
    """A line as the list showed it: nothing is written when the note has changed since."""

    note_id: str = Field(max_length=64)
    position: int = Field(ge=0)
    digest: str = Field(max_length=64)
    rev: int


class PointTicked(Out):
    rev: int


class PointTask(Out):
    task_id: str
    title: str
    rev: int
    version: int
    was: Literal["new", "trash", "purged", "kept"]


class PointUndo(BaseModel):
    note_id: str = Field(max_length=64)
    task_id: str = Field(max_length=64)
    rev: int
    version: int = Field(ge=1)


class MeetingPageOut(BaseModel):
    """What goes with a meeting's note (B-119): the meeting, and what earlier ones left open."""

    meeting_id: str
    title: str
    start_at: datetime
    all_day: bool
    people: list[str]
    last_time: OpenPointsOut
    box_unlocked: bool


@router.post("/api/notes/{note_id}/meeting/take-box", status_code=status.HTTP_204_NO_CONTENT)
def take_meeting_box(note_id: str, c: ContainerDep) -> Response:
    c.meeting_notes.take_box(note_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/api/notes/{note_id}/meeting", response_model=MeetingPageOut | None)
def meeting_page(note_id: str, c: ContainerDep) -> MeetingPageOut | None:
    page = c.meeting_notes.page(note_id)
    if page is None:
        return None
    m = page.meeting
    return MeetingPageOut(
        meeting_id=m.id,
        title=m.title,
        start_at=m.start_at,
        all_day=m.all_day,
        people=page.people,
        last_time=OpenPointsOut.model_validate(page.last_time),
        box_unlocked=page.box_unlocked,
    )


@router.get("/api/notes/points", response_model=OpenPointsOut)
def open_points(
    c: ContainerDep, person: str | None = Query(default=None, max_length=64)
) -> OpenPointsOut:
    """Every unticked checklist line of the notes; locked and archived notes are not looked at."""
    return OpenPointsOut.model_validate(c.open_points.list(person))


@router.post("/api/notes/points/tick", response_model=PointTicked)
def tick_point(body: PointRef, c: ContainerDep) -> PointTicked:
    rev = c.open_points.tick(body.note_id, body.position, body.digest, body.rev)
    return PointTicked(rev=rev)


@router.post(
    "/api/notes/points/task", response_model=PointTask, status_code=status.HTTP_201_CREATED
)
def task_for_point(body: PointRef, c: ContainerDep) -> PointTask:
    made = c.open_points.make_task(body.note_id, body.position, body.digest, body.rev)
    return PointTask.model_validate(made)


@router.post("/api/notes/points/task/undo", response_model=PointTicked)
def undo_task_for_point(body: PointUndo, c: ContainerDep) -> PointTicked:
    rev = c.open_points.undo_task(body.note_id, body.task_id, body.rev, body.version)
    return PointTicked(rev=rev)


class MarkOut(Out):
    kind: str
    done: bool


class MarkedLineOut(Out):
    position: int
    digest: str
    heading: str
    text: str
    marks: list[MarkOut]
    people: list[str]


class MarkedNoteOut(Out):
    note_id: str
    title: str
    rev: int
    date: str
    meeting_id: str | None
    meeting: str | None
    lines: list[MarkedLineOut]


class MarksOut(Out):
    notes: list[MarkedNoteOut]
    people: dict[str, str]


class MarkDone(PointRef):
    kind: Literal["question", "follow up"]
    done: bool


@router.get("/api/notes/marks", response_model=MarksOut)
def note_marks(c: ContainerDep) -> MarksOut:
    """Every marked line of the notes; locked and archived notes are not looked at."""
    return MarksOut.model_validate(c.note_marks.list())


@router.post("/api/notes/marks/done", response_model=PointTicked)
def mark_done(body: MarkDone, c: ContainerDep) -> PointTicked:
    rev = c.note_marks.done(
        body.note_id, body.position, body.digest, body.rev, body.kind, body.done
    )
    return PointTicked(rev=rev)


@router.get("/api/notes/titles", responses=declared(list[NoteTitleOut]))
def note_titles(c: ContainerDep) -> list[dict[str, str]]:
    """Every note's id and title, for [[link]] autocomplete and resolving."""
    return c.notes.titles()


@router.get("/api/notes/graph", responses=declared(NoteGraphOut))
def note_graph(c: ContainerDep, note: str | None = None, depth: int = 1) -> dict[str, Any]:
    """The [[link]] graph: all notes, or ``depth`` steps around one note."""
    return c.notes.graph(note, depth)


class FromTemplateIn(BaseModel):
    template_id: str
    title: str = Field(default="", max_length=300)
    blanks: dict[str, str] | None = Field(
        default=None, max_length=40, description="Answers to the template's own blanks"
    )


@router.post(
    "/api/notes/from-template", response_model=NoteOut, status_code=status.HTTP_201_CREATED
)
def from_template(body: FromTemplateIn, c: ContainerDep) -> NoteOut:
    return NoteOut.model_validate(c.notes.from_template(body.template_id, body.title, body.blanks))


@router.get("/api/notes/{note_id}/connections", responses=declared(NoteConnectionsOut))
def connections(note_id: str, c: ContainerDep) -> dict[str, Any]:
    """Outgoing links, backlinks, unlinked mentions and the outline of a note."""
    return c.notes.connections(note_id)


class PartOut(Out):
    level: int
    text: str


class NoteOutlineOut(Out):
    id: str
    title: str
    rev: int
    locked: bool
    sealed: bool
    headings: list[PartOut]


@router.get("/api/notes/{note_id}/outline", response_model=NoteOutlineOut)
def note_outline(note_id: str, c: ContainerDep) -> Outline:
    """The headings of a note, to choose where text goes (``under``: the number in this list)."""
    return c.note_content.outline(note_id)


class ContentMoveIn(BaseModel):
    source_id: str
    source_rev: int
    piece: str = Field(max_length=5_000_000)
    left: str | None = Field(
        default=None, max_length=5_000_000, description="the source without the piece; none: copy"
    )
    link: str = Field(default="", max_length=2000)
    target_id: str | None = None
    target_rev: int | None = None
    title: str = Field(default="", max_length=500)
    under: int | None = Field(default=None, ge=0)
    allow_locked: bool = False
    key: str = Field(
        default="", max_length=100, description="sent again with the same key, it is done once"
    )


class ContentStep(Out):
    id: str
    rev: int
    version: int

    def step(self) -> Step:
        return Step(self.id, self.rev, self.version)


class ContentUndoIO(Out):
    """What a move did; send it back to ``/api/notes/content/undo`` to reverse it."""

    source: ContentStep | None = None
    target: ContentStep | None = None
    created: str | None = None
    created_rev: int = 0
    links: list[ContentStep] = Field(default_factory=list)
    key: str = Field(default="", max_length=100)


class ContentMovedOut(Out):
    source: NoteOut
    target: NoteOut
    undo: ContentUndoIO
    links_updated: int
    links_kept: int
    links_locked: int


class ContentUndoneOut(Out):
    links_kept: int


@router.post("/api/notes/content/move", response_model=ContentMovedOut)
def move_content(body: ContentMoveIn, c: ContainerDep) -> ContentMoved:
    """Move (or copy) a part of a note into another one: both change, or none does."""
    return c.note_content.move(ContentMove(**body.model_dump()))


class ContentAddIn(BaseModel):
    target_id: str
    target_rev: int
    piece: str = Field(max_length=5_000_000)
    key: str = Field(
        default="", max_length=100, description="sent again with the same key, it is done once"
    )


class ContentAddedOut(Out):
    target: NoteOut
    undo: ContentUndoIO


@router.post("/api/notes/content/add", response_model=ContentAddedOut)
def add_content(body: ContentAddIn, c: ContainerDep) -> ContentAdded:
    """Put text that is in no note at the end of one; ``content/undo`` takes it back."""
    return c.note_content.add(**body.model_dump())


@router.post("/api/notes/content/undo", response_model=ContentUndoneOut)
def undo_content(body: ContentUndoIO, c: ContainerDep) -> ContentUndoneOut:
    """Both notes as they were, unless one was changed since (409: nothing happens)."""
    kept = c.note_content.undo(
        ContentUndo(
            source=body.source.step() if body.source else None,
            target=body.target.step() if body.target else None,
            created=body.created,
            created_rev=body.created_rev,
            links=[s.step() for s in body.links],
            key=body.key,
        )
    )
    return ContentUndoneOut(links_kept=kept)


class LinkMentionIn(BaseModel):
    source_id: str


@router.post("/api/notes/{note_id}/link-mention", response_model=NoteOut)
def link_mention(note_id: str, body: LinkMentionIn, c: ContainerDep) -> NoteOut:
    """Turn an unlinked mention of this note in another note into a [[link]]."""
    return NoteOut.model_validate(c.notes.link_mention(note_id, body.source_id))


@router.get("/api/notes/{note_id}", response_model=NoteOut)
def get_note(note_id: str, c: ContainerDep) -> NoteOut:
    return NoteOut.model_validate(c.notes.get(note_id))


@router.patch("/api/notes/{note_id}", response_model=NoteOut)
def update_note(note_id: str, body: NoteUpdate, c: ContainerDep) -> NoteOut:
    changes = body.model_dump(exclude_unset=True)
    snapshot = bool(changes.pop("snapshot", False))
    base_rev = changes.pop("base_rev", None)
    propagate = bool(changes.pop("propagate_links", True))
    reason = changes.pop("reason", None)
    keep = bool(changes.pop("keep_stored", False))
    return NoteOut.model_validate(
        c.notes.update(
            note_id,
            changes,
            force_snapshot=snapshot,
            base_rev=base_rev,
            propagate_links=propagate,
            reason=reason,
            keep_stored=keep,
        )
    )


@router.delete("/api/notes/{note_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_note(note_id: str, c: ContainerDep, if_empty: bool = False) -> Response:
    """Move a note to the trash (``if_empty``: only while it is still empty and untitled)."""
    c.notes.delete(note_id, only_if_empty=if_empty)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/api/notes/{note_id}/versions", response_model=list[NoteVersionOut])
def list_versions(note_id: str, c: ContainerDep) -> list[NoteVersionOut]:
    return [NoteVersionOut.model_validate(v) for v in c.notes.versions(note_id)]


@router.get("/api/notes/{note_id}/versions/{version}", response_model=NoteVersionOut)
def get_version(note_id: str, version: int, c: ContainerDep) -> NoteVersionOut:
    return NoteVersionOut.model_validate(c.notes.get_version(note_id, version))


@router.post("/api/notes/{note_id}/versions/{version}/restore", response_model=NoteOut)
def restore_version(note_id: str, version: int, c: ContainerDep) -> NoteOut:
    return NoteOut.model_validate(c.notes.restore(note_id, version))


@router.get("/api/links", response_model=list[LinkOut])
def list_links(entity_type: EntityType, entity_id: str, c: ContainerDep) -> list[LinkOut]:
    return [LinkOut.model_validate(l) for l in c.links.links_for(entity_type, entity_id)]  # noqa: E741


@router.post("/api/links", response_model=LinkOut, status_code=status.HTTP_201_CREATED)
def create_link(body: LinkCreate, c: ContainerDep) -> LinkOut:
    return LinkOut.model_validate(
        c.links.link(body.source_type, body.source_id, body.target_type, body.target_id)
    )


@router.delete("/api/links/{link_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_link(link_id: str, c: ContainerDep) -> Response:
    c.links.unlink(link_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/api/notes/{note_id}/lock", response_model=NoteOut)
def lock_note(note_id: str, response: Response, c: ContainerDep) -> NoteOut:
    """Encrypt this note and its pictures with the lock password (the lock must be open)."""
    out = NoteOut.model_validate(c.notes.lock(note_id))
    out.pictures_open = c.pictures.still_open(note_id=note_id)
    forget_cached_pictures(response, c)
    return out


@router.delete("/api/notes/{note_id}/lock", response_model=NoteOut)
def remove_note_lock(note_id: str, c: ContainerDep) -> NoteOut:
    return NoteOut.model_validate(c.notes.remove_lock(note_id))
