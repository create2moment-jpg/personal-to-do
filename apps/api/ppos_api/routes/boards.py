"""Whiteboards (Miro-style): boards, items, batched saves."""

from __future__ import annotations

from dataclasses import asdict
from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, Query, Request, Response, status
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, BaseModel, Field
from starlette.concurrency import run_in_threadpool

from ppos.application.boards import BoardConflictError
from ppos.domain import miro_import
from ppos.domain.board_versions import BoardVersion
from ppos.domain.boards import TEMPLATES, Board
from ppos.domain.pictures import on_board
from ppos.shared.errors import ValidationError
from ppos_api.answers import declared
from ppos_api.answers.boards import (
    BoardCardOut,
    BoardContentOut,
    BoardImageOut,
    BoardImportedOut,
    BoardRevisionOut,
    BoardSavedOut,
    BoardsPurgedOut,
    BoardVersionContentOut,
    VersionsRemovedOut,
)
from ppos_api.deps import ContainerDep
from ppos_api.pictures import forget_cached_pictures, picture
from ppos_api.schemas import BasedOn

router = APIRouter(prefix="/api/boards", tags=["boards"])


class BoardOut(BaseModel):
    id: str
    title: str
    emoji: str | None
    viewport: dict[str, float]
    version: int
    locked: bool = False
    starred: bool = False
    is_template: bool = False
    project_id: str | None = None
    area_id: str | None = None
    pictures_open: int = 0  # just locked: pictures that stay readable, something open uses them
    created_at: datetime
    updated_at: datetime
    item_count: int = 0
    links_left: int = 0  # just renamed: notes whose link to it could not follow
    links_why: str = ""  # "locked", "taken" or "unlinkable"
    note_locked: str = ""  # just restored, and its note is locked: "locked" or "open"


def _board(b: Board, n: int = 0) -> BoardOut:
    return BoardOut(**asdict(b), item_count=n)


@router.get("", response_model=list[BoardOut])
def list_boards(c: ContainerDep) -> list[BoardOut]:
    return [_board(b, n) for b, n in c.boards.all()]


@router.get("/templates")
def templates() -> dict[str, str]:
    return {k: v[0] for k, v in TEMPLATES.items()}


class SketchesOut(BaseModel):
    templates: dict[str, list[dict[str, Any]]]


@router.get("/templates/sketches", response_model=SketchesOut)
def template_sketches(c: ContainerDep) -> SketchesOut:
    return SketchesOut(templates=c.boards.template_sketches())


class FoundBoard(BaseModel):
    id: str
    snippet: str


@router.get("/search", response_model=list[FoundBoard])
def search(c: ContainerDep, q: str = Query(max_length=200)) -> list[dict[str, str]]:
    return c.boards.search(q)


class SketchOut(BaseModel):
    items: list[dict[str, Any]]


@router.get("/{board_id}/sketch", response_model=SketchOut)
def board_sketch(board_id: str, response: Response, c: ContainerDep) -> SketchOut:
    response.headers["Cache-Control"] = "no-store"
    return SketchOut(items=c.boards.sketch(board_id))


class FileIn(BaseModel):
    starred: bool | None = None
    project_id: str | None = None
    area_id: str | None = None


@router.patch("/{board_id}/home", response_model=BoardOut)
def file_board(board_id: str, body: FileIn, c: ContainerDep) -> BoardOut:
    return _board(c.boards.file(board_id, body.model_dump(exclude_unset=True)))


class CopyIn(BaseModel):
    template: bool = False


@router.post("/{board_id}/copy", response_model=BoardOut, status_code=status.HTTP_201_CREATED)
def copy_board(board_id: str, body: CopyIn, c: ContainerDep) -> BoardOut:
    return _board(c.boards.copy(board_id, body.template))


class DeletedBoardOut(BoardOut):
    deleted_at: datetime


@router.get("/trash", response_model=list[DeletedBoardOut])
def deleted_boards(c: ContainerDep) -> list[DeletedBoardOut]:
    """Deleted boards, newest first. They stay until deleted for good."""
    return [DeletedBoardOut(**asdict(b) | {"item_count": n}) for b, n in c.boards.trashed()]


class ShownBoard(BaseModel):
    id: str
    deleted_at: datetime


@router.post("/trash/{board_id}/restore", response_model=BoardOut)
def restore_deleted_board(board_id: str, c: ContainerDep) -> BoardOut:
    return _board(c.boards.restore_deleted(board_id))


class PurgeIn(BaseModel):
    boards: list[ShownBoard] = Field(max_length=1000)


@router.post("/trash/purge", responses=declared(BoardsPurgedOut))
def purge_deleted_boards(body: PurgeIn, c: ContainerDep) -> dict[str, list[str]]:
    """Delete the listed boards for good, each only if it is still in the trash with the same
    ``deleted_at`` the person was shown. Answers which were purged and which were skipped."""
    purged, skipped = c.boards.purge_deleted([(b.id, b.deleted_at) for b in body.boards])
    return {"purged": purged, "skipped": skipped}


# ----------------------------------------------------------------- earlier versions (B-158)
class BoardVersionOut(BaseModel):
    number: int
    made_at: datetime
    reason: str
    name: str
    changes: str  # what is different from the version before, in words
    items: int


def _version(v: BoardVersion) -> BoardVersionOut:
    return BoardVersionOut(**{k: getattr(v, k) for k in BoardVersionOut.model_fields})


class VersionName(BaseModel):
    name: str = Field(max_length=200)


class BoardVersionSpaceOut(BaseModel):
    count: int
    bytes: int
    old_count: int  # without a name and older than asked
    old_bytes: int
    old_locked: int  # more of them, on locked boards while the lock is closed


class RemoveVersionsIn(BaseModel):
    before: AwareDatetime


@router.get("/versions", response_model=BoardVersionSpaceOut)
def version_space(c: ContainerDep, before: AwareDatetime | None = None) -> BoardVersionSpaceOut:
    """How much the earlier versions of all boards hold."""
    return BoardVersionSpaceOut(**asdict(c.boards.versions.space(before)))


@router.post("/versions/remove", responses=declared(VersionsRemovedOut))
def remove_versions(body: RemoveVersionsIn, c: ContainerDep) -> dict[str, int]:
    """Remove the versions without a name made before a moment. Nothing else ever does."""
    return {"removed": c.boards.versions.remove_unnamed(body.before)}


@router.get("/{board_id}/versions", response_model=list[BoardVersionOut])
def versions(board_id: str, c: ContainerDep) -> list[BoardVersionOut]:
    """Newest first."""
    return [_version(v) for v in c.boards.versions.all(board_id)]


@router.post(
    "/{board_id}/versions", response_model=BoardVersionOut, status_code=status.HTTP_201_CREATED
)
def keep_version(board_id: str, body: VersionName, c: ContainerDep) -> BoardVersionOut:
    return _version(c.boards.versions.keep(board_id, body.name))


@router.post("/{board_id}/versions/before-restore", status_code=status.HTTP_204_NO_CONTENT)
def keep_before_restore(board_id: str, c: ContainerDep) -> None:
    """Keep the board as it is now; when that fails, no version is brought back."""
    c.boards.versions.keep_before_restore(board_id)


@router.get("/{board_id}/versions/{number}", responses=declared(BoardVersionContentOut))
def get_version(board_id: str, number: int, c: ContainerDep) -> dict[str, Any]:
    """Everything that was on the board, to look at."""
    v = c.boards.versions.get(board_id, number)
    return {
        "version": _version(v.version).model_dump(mode="json"),
        "items": v.items,
        "refs": v.refs,
    }


@router.patch("/{board_id}/versions/{number}", response_model=BoardVersionOut)
def rename_version(
    board_id: str, number: int, body: VersionName, c: ContainerDep
) -> BoardVersionOut:
    return _version(c.boards.versions.rename(board_id, number, body.name))


@router.post(
    "/{board_id}/versions/{number}/open",
    response_model=BoardOut,
    status_code=status.HTTP_201_CREATED,
)
def open_version(board_id: str, number: int, c: ContainerDep) -> BoardOut:
    """A new board with what is in this version (locked if the board is)."""
    return _board(c.boards.versions.open_as_board(board_id, number))


class BoardIn(BaseModel):
    title: str = Field(default="", max_length=200)
    template: str = "blank"
    emoji: str | None = Field(default=None, max_length=16)
    locked: bool = False  # locked from the start (the lock must be open)
    project_id: str | None = Field(default=None, max_length=64)  # filed there in the same step


@router.post("", response_model=BoardOut, status_code=status.HTTP_201_CREATED)
def create(body: BoardIn, c: ContainerDep) -> BoardOut:
    board = c.boards.create(
        body.title, body.template, body.emoji, locked=body.locked, project_id=body.project_id
    )
    return _board(board)


@router.get("/files/{name}")
def board_image(name: str, request: Request, c: ContainerDep) -> Response:
    """An image placed on a board (content-addressed, served as an image only)."""
    return picture(request, c, on_board(name), c.boards.image)


@router.get("/{board_id}", responses=declared(BoardContentOut))
def get_board(board_id: str, c: ContainerDep) -> dict[str, Any]:
    v = c.boards.get(board_id)
    return {
        "board": _board(v.board, len(v.items)).model_dump(mode="json"),
        "items": [
            {k: val for k, val in asdict(i).items() if k not in ("board_id", "created_at")}
            | {"updated_at": i.updated_at.isoformat()}
            for i in v.items
        ],
        "refs": v.refs,
    }


class BoardPatch(BasedOn):
    title: str | None = Field(default=None, max_length=200)
    emoji: str | None = Field(default=None, max_length=16)
    viewport: dict[str, float] | None = None


@router.patch("/{board_id}", response_model=BoardOut)
def update(board_id: str, body: BoardPatch, c: ContainerDep) -> BoardOut:
    return _board(c.boards.update(board_id, *body.parts()))


@router.delete("/{board_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete(board_id: str, c: ContainerDep) -> Response:
    c.boards.delete(board_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


class ChangesIn(BaseModel):
    upserts: list[dict[str, Any]] = Field(default_factory=list, max_length=2000)
    deletes: list[str] = Field(default_factory=list, max_length=2000)
    # id -> the revision the editor last saw: an item saved after that is kept, not deleted
    delete_bases: dict[str, str] = Field(default_factory=dict, max_length=2000)
    # what this save is for: the board as it was before is kept as a version
    keep: Literal["tidy", "draw", "restore"] | None = None


@router.post("/{board_id}/changes", responses=declared(BoardSavedOut))
def changes(board_id: str, body: ChangesIn, c: ContainerDep) -> Response:
    """Save edits. An upsert may carry ``base`` (the item's ``updated_at`` as the editor last
    saw it), just the fields it changed and their values at that revision (``base_values``);
    the server merges field by field (see ``ppos.application.boards``). A real text conflict
    answers 409 with the current items; items deleted elsewhere are listed in ``gone``;
    orphaned or invalid items are reported (``dropped`` / ``rejected``), not fatal."""
    try:
        r = c.boards.save_changes(
            board_id,
            body.upserts,
            body.deletes,
            # sent at all (even empty): a current client, whose deletes are all guarded
            body.delete_bases if "delete_bases" in body.model_fields_set else None,
            body.keep,
        )
    except BoardConflictError as exc:
        return JSONResponse(
            {"detail": str(exc), "error": "BoardConflictError", "conflicts": exc.conflicts},
            status_code=status.HTTP_409_CONFLICT,
        )
    return JSONResponse(
        {
            "version": r.version,
            "base_version": r.base_version,
            "revisions": r.revisions,
            "dropped": r.dropped,
            "rejected": r.rejected,
            "gone": r.gone,
            "merged": r.merged,
            "skipped": r.skipped,
            "kept": r.kept,
        }
    )


@router.get("/{board_id}/revision", responses=declared(BoardRevisionOut))
def revision(board_id: str, c: ContainerDep) -> dict[str, Any]:
    """Cheap change check for tabs that poll: the version moves with every saved edit."""
    version, updated = c.boards.revision(board_id)
    return {"version": version, "updated_at": updated.isoformat()}


@router.post("/{board_id}/items/{item_id}/to-task", responses=declared(BoardCardOut))
def to_task(board_id: str, item_id: str, c: ContainerDep) -> dict[str, Any]:
    card = c.boards.to_task(board_id, item_id)
    return {"id": card.id, "ref_type": card.ref_type, "ref_id": card.ref_id}


@router.post("/{board_id}/images", responses=declared(BoardImageOut))
async def upload_image(board_id: str, request: Request, c: ContainerDep) -> dict[str, str]:
    """Store an image (PNG, JPEG, GIF, WebP; type checked from the bytes) for this board."""
    data = await request.body()
    name = await run_in_threadpool(c.boards.save_image, board_id, data)
    return {"name": name, "url": f"/api/boards/files/{name}"}


MAX_IMPORT = 100 * 1024 * 1024


@router.post(
    "/import", status_code=status.HTTP_201_CREATED, responses=declared(BoardImportedOut, 201)
)
async def import_board(filename: str, request: Request, c: ContainerDep) -> dict[str, Any]:
    """Import a Miro board: CSV export, item JSON, or a .rtb backup when it is readable."""
    data = await request.body()
    if len(data) > MAX_IMPORT:
        raise ValidationError("the file is larger than 100 MB")
    parsed = await run_in_threadpool(miro_import.parse, filename, data)
    if not parsed.items:
        raise ValidationError("nothing to import was found in this file")
    board = await run_in_threadpool(
        c.boards.import_board, parsed.title, parsed.items, parsed.source
    )
    return {
        "board": _board(board, len(parsed.items)).model_dump(mode="json"),
        "imported": len(parsed.items),
        "skipped": parsed.skipped,
        "source": parsed.source,
    }


class MadeFromOut(BaseModel):
    id: str
    title: str
    is_template: bool


@router.get("/{board_id}/copies", response_model=list[MadeFromOut])
def board_copies(board_id: str, c: ContainerDep) -> list[MadeFromOut]:
    """Readable copies and templates of this board: said before it is locked."""
    return [
        MadeFromOut(id=b.id, title=b.title, is_template=b.is_template)
        for b in c.boards.made_from(board_id)
    ]


@router.post("/{board_id}/lock", response_model=BoardOut)
def lock_board(board_id: str, response: Response, c: ContainerDep) -> BoardOut:
    """Encrypt this board's text and pictures with the lock password (the lock must be open)."""
    out = _board(c.boards.lock(board_id))
    out.pictures_open = c.pictures.still_open(board_id=board_id)
    forget_cached_pictures(response, c)
    return out


@router.delete("/{board_id}/lock", response_model=BoardOut)
def remove_board_lock(board_id: str, c: ContainerDep) -> BoardOut:
    return _board(c.boards.remove_lock(board_id))
