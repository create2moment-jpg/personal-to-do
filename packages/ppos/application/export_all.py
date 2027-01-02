"""Export everything (B-138): one zip that can be read without the app.

Built whole in memory and handed to the browser: nothing is written to disk on the way, so a
cancelled or killed export leaves nothing behind. Boards are drawn by the page (only it can), which
adds their pictures to this zip; here they are only listed.

Locked notes and boards are left out and listed, unless the person asked for them with the lock
open. The password vault is never read.
"""

from __future__ import annotations

import csv
import html
import io
import re
import threading
import zipfile
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import tzinfo
from typing import Any, Protocol
from urllib.parse import quote

from ppos.application.boards import BoardService
from ppos.application.documents import DocumentService
from ppos.application.note_properties import NotePropertyService
from ppos.application.vault import NotesWritten, VaultService
from ppos.domain.file_names import file_name, fit_path
from ppos.shared.clock import Clock
from ppos.shared.errors import ConflictError, ValidationError

BOARD_FILES = ("pdf", "png", "svg", "txt")
ONE_AT_A_TIME = "an export is already being made: wait for it to end, then start again"
EXCEL_CELL = 32_000  # Excel holds 32,767 characters in a cell; more spills into further rows
# Everything a table of the database holds is here, named to the person, or internal. A test goes
# through the tables of a new database: a new table must be put in one of the three.
EXPORTED = frozenset(
    {
        "board_items",
        "boards",
        "book_nodes",
        "books",
        "career_expectations",
        "checklists",
        "daily_plans",
        "dialogues",
        "documents",
        "evidence_links",
        "goal_expectations",
        "goal_projects",
        "goal_skills",
        "goals",
        "habit_checks",
        "habits",
        "links",
        "meeting_notes",
        "meeting_people",
        "meeting_series",
        "meetings",
        "note_areas",
        "note_home_names",
        "note_properties",
        "note_property_seals",
        "note_property_values",
        "notes",
        "people",
        "person_profiles",
        "prepare_drafts",
        "projects",
        "mandala_cells",
        "mandala_charts",
        "renewals",
        "reviews",
        "scratch_pads",
        "skill_evidence",
        "skill_ratings",
        "skills",
        "sprint_scope_events",
        "sprints",
        "task_dependencies",
        "tasks",
        "topics",
        "weekly_plans",
    }
)
# (how the person reads it, the tables). The same words stand in Settings (ExportAll.tsx).
NOT_IN: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("passwords", ()),
    ("boards as data the app can edit (they are pictures here)", ()),
    (
        "earlier versions of notes, boards and prompts",
        ("note_versions", "board_versions", "board_version_pictures", "prompt_versions"),
    ),
    ("what is in the trash", ("note_trash", "book_trash")),
    ("the activity history and the numbers reviews were worked out from", ("audit_log",)),
    (
        "the templates and offers of meeting series and the calendar files imported",
        ("series_templates", "meeting_offers", "calendar_imports"),
    ),
    ("workflow schedules and runs", ("workflow_schedules", "workflow_runs")),
    ("saved note views", ("note_views",)),
    ("how the tables of notes are set up", ("note_tables",)),
    ("words read from pictures", ("picture_text",)),
    ("what was taken out of documents", ("document_chunks", "fact_runs", "facts")),
    ("settings and the setup of the lock", ("workspace_settings", "ai_settings", "lock_keys")),
)
INTERNAL: dict[str, str] = {
    "dialogue_pages": "which notes came from a dialogue's page, kept so they stay private",
    "board_image_marks": "bookkeeping of which board pictures may be removed",
    "recorded_since": "bookkeeping of since when something is recorded",
    "embeddings": "search-by-meaning vectors, rebuilt from the rest",
    "schema_migrations": "which upgrades the database has had",
    "note_links": "the [[links]] stand in the text of the notes",
    "note_points": "the checklist lines of the notes, rebuilt from them",
    "search_index": "full-text index, rebuilt from the rest",
    "search_index_rows": "where each thing is in the full-text index",
    "search_index_config": "full-text index",
    "search_index_content": "full-text index",
    "search_index_data": "full-text index",
    "search_index_docsize": "full-text index",
    "search_index_idx": "full-text index",
    "sqlite_sequence": "the database's own counters",
    "upgrade_steps": "bookkeeping of upgrades",
}
NOT_A_BACKUP = "This is a copy to read, not a full copy to restore from: for that, make a backup."


def not_included() -> str:
    return ", ".join(words for words, _ in NOT_IN)


# what the server may hold in memory: the pictures, files and texts that go in
MAX_BYTES = 1024**3
MAX_ENTRIES = 60_000  # a zip in its plain form counts to 65,535 and the page adds the boards
_RISKY = ("=", "+", "-", "@", "\t", "\r")


@dataclass
class Table:
    name: str
    columns: list[str]
    rows: list[list[Any]]


@dataclass
class Page:
    path: list[str]  # folders, then the title
    body: str


@dataclass
class Rows:
    tables: list[Table]
    pages: list[Page]


class RowSource(Protocol):
    def read(self, tz: tzinfo, include_locked: bool) -> Rows: ...

    def size(self, include_locked: bool) -> int: ...


@dataclass
class BoardListed:
    id: str
    title: str
    name: str  # the file name of its pictures, without the ending
    locked: bool


@dataclass
class BoardDrawn:
    """What the page made of a board."""

    id: str
    name: str
    files: list[str] = field(default_factory=list)
    problem: str = ""


def safe_cell(value: Any, separator: str) -> str:
    """One CSV cell that Excel shows and never runs.

    Text starting like a formula gets an apostrophe in front. So that no formula appears either
    when Excel splits the file at the other separator (a computer set up for another country),
    one of these characters after such a separator or a line break gets a space in front."""
    if isinstance(value, bool):
        return "yes" if value else "no"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        text = f"{value:g}"
        return text.replace(".", ",") if separator == ";" else text
    text = str(value).replace("\r\n", "\n").replace("\x00", "")
    others = "," if separator == ";" else ";"
    text = re.sub(rf'([{others}\t\n\r]"*)(?=[=+\-@])', r"\1 ", text)
    return "'" + text if text.startswith(_RISKY) else text


def to_csv(table: Table, separator: str, long: dict[str, str]) -> bytes:
    """UTF-8 with a byte-order mark, so that Excel reads umlauts. Cells too long for Excel are cut
    and kept whole in ``long`` (file name -> text)."""
    out = io.StringIO()
    w = csv.writer(out, delimiter=separator, quoting=csv.QUOTE_ALL, lineterminator="\r\n")
    w.writerow(table.columns)
    for number, row in enumerate(table.rows, start=2):
        cells = []
        for column, value in zip(table.columns, row, strict=True):
            cell = safe_cell(value, separator)
            if len(cell) > EXCEL_CELL:
                name = f"{table.name} row {number} {file_name(column)}.txt"
                long[name] = str(value)
                cell = cell[:EXCEL_CELL] + f"\n[cut: the whole text is in long texts/{name}]"
            cells.append(cell)
        w.writerow(cells)
    return b"\xef\xbb\xbf" + out.getvalue().encode("utf-8", "replace")


def _unique(used: set[str], stem: str, ending: str) -> str:
    name, i = f"{stem}{ending}", 2
    while name.casefold() in used:
        name, i = f"{stem} ({i}){ending}", i + 1
    used.add(name.casefold())
    return name


class ExportAllService:
    def __init__(
        self,
        vault: VaultService,
        boards: BoardService,
        documents: DocumentService,
        rows: RowSource,
        clock: Clock,
        tz: Callable[[], tzinfo],
        properties: NotePropertyService,
    ) -> None:
        self._properties = properties
        self._vault = vault
        self._boards = boards
        self._documents = documents
        self._rows = rows
        self._clock = clock
        self._tz = tz
        self._busy = threading.Lock()

    def check(self, include_locked: bool) -> None:
        """Before anything is drawn or packed: is one running, and will it fit."""
        if self._busy.locked():
            raise ConflictError(ONE_AT_A_TIME)
        self._check_size(include_locked)

    def _check_size(self, include_locked: bool) -> None:
        size = self._rows.size(include_locked)
        if size > MAX_BYTES:
            raise ValidationError(
                f"too large to export in one zip: your pictures, files and texts are"
                f" {size / 1024**3:.1f} GB and the most is {MAX_BYTES / 1024**3:.0f} GB."
                " A backup holds everything."
            )

    def boards(self) -> list[BoardListed]:
        used: set[str] = set()
        listed = []
        for board, _count in sorted(self._boards.all(), key=lambda x: x[0].created_at):
            name = _unique(used, file_name(board.title), "")
            listed.append(BoardListed(board.id, board.title, name, board.locked))
        return listed

    def build(self, *, include_locked: bool, separator: str, drawn: Sequence[BoardDrawn]) -> bytes:
        # one at a time: each holds everything in memory
        if not self._busy.acquire(blocking=False):
            raise ConflictError(ONE_AT_A_TIME)
        try:
            self._check_size(include_locked)
            return self._build(include_locked, separator, drawn)
        finally:
            self._busy.release()

    def _build(self, include_locked: bool, separator: str, drawn: Sequence[BoardDrawn]) -> bytes:
        if separator not in (",", ";"):
            raise ValidationError("the separator is a comma or a semicolon")
        boards = self.boards()
        by_id = {b.id: b for b in boards}
        for d in drawn:
            plain = d.name and not d.name.startswith(".") and "/" not in d.name
            if not plain or "\\" in d.name or set(d.files) - set(BOARD_FILES):
                raise ValidationError("not a file name")
            board = by_id.get(d.id)
            # the page adds what it drew: a board locked or removed since then must not get in
            if d.files and (board is None or (board.locked and not include_locked)):
                raise ValidationError("a board was locked or removed meanwhile: start again")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            notes = self._vault.write_notes(
                z, prefix="notes/", include_locked=include_locked, relative_pictures=True
            )
            rows = self._rows.read(self._tz(), include_locked)
            tables = []
            long: dict[str, str] = {}
            columns, values = self._properties.export_rows(include_locked)
            if len(columns) > 1:  # a row per note that has a value, a column per property
                rows.tables.append(Table("note properties", columns, values))
            for table in rows.tables:
                path = f"tables/{table.name}.csv"
                z.writestr(path, to_csv(table, separator, long))
                tables.append((path, table.name, len(table.rows)))
            for name, text in long.items():
                z.writestr(f"tables/long texts/{name}", text.encode("utf-8", "replace"))
            pages = self._write_pages(z, rows.pages)
            files, lost = self._write_documents(z)
            if len(z.filelist) > MAX_ENTRIES:
                raise ValidationError("more files than one zip holds")
            index = self._index(notes, tables, pages, files, lost, by_id, drawn, include_locked)
            z.writestr("index.html", index.encode("utf-8", "replace"))
        return buf.getvalue()

    def _write_pages(self, z: zipfile.ZipFile, pages: Sequence[Page]) -> list[tuple[str, str]]:
        used: set[str] = set()
        out = []
        for page in pages:
            stem = fit_path("/".join(file_name(part) for part in page.path))
            path = _unique(used, stem, ".md")
            z.writestr(path, page.body.encode("utf-8", "replace"))
            out.append((path, path[:-3]))
        return out

    def _write_documents(self, z: zipfile.ZipFile) -> tuple[list[tuple[str, str]], list[str]]:
        used: set[str] = set()
        out: list[tuple[str, str]] = []
        lost: list[str] = []
        for doc in self._documents.find():
            try:
                data = self._documents.original(doc.id)[1]
            except OSError:
                lost.append(doc.filename)
                continue
            stem, dot, ending = doc.filename.rpartition(".")
            if not dot:
                stem, ending = doc.filename, ""
            tail = f".{file_name(ending)[:16]}" if ending else ""
            path = _unique(used, fit_path(f"files/{file_name(stem)}"), tail)
            z.writestr(path, data)
            out.append((path, doc.title))
        return out, lost

    def _index(
        self,
        notes: NotesWritten,
        tables: Sequence[tuple[str, str, int]],
        pages: Sequence[tuple[str, str]],
        files: Sequence[tuple[str, str]],
        lost: Sequence[str],
        boards: dict[str, BoardListed],
        drawn: Sequence[BoardDrawn],
        include_locked: bool,
    ) -> str:
        e = html.escape

        def link(path: str, text: str) -> str:
            return f'<a href="{e(quote(path))}">{e(text)}</a>'

        def section(title: str, items: Sequence[str], empty: str = "None.") -> str:
            body = f"<ul>{''.join(f'<li>{i}</li>' for i in items)}</ul>" if items else None
            return f"<h2>{e(title)}</h2>{body or f'<p>{e(empty)}</p>'}"

        made = {d.id: d for d in drawn}
        board_items = []
        left_boards = []
        for b in boards.values():
            if b.locked and not include_locked:
                left_boards.append(f"Board: {e(b.title)}")
                continue
            d = made.get(b.id)
            links = []
            if d:
                for f in d.files:
                    what = "slide notes and comments" if f == "txt" else f.upper()
                    links.append(link(f"boards/{d.name}.{f}", what))
            problem = d.problem if d else "no picture was made"
            said = " · ".join(links) + (f" <em>{e(problem)}</em>" if problem else "")
            board_items.append(f"{e(b.title)}: {said}")

        folders: dict[str, list[str]] = {}
        for path, title in notes.files:
            folder = path[len("notes/") :].rsplit("/", 1)[0]
            folders.setdefault(folder, []).append(f"<li>{link(path, title)}</li>")
        note_list = "".join(
            f"<h3>{e(folder)}</h3><ul>{''.join(items)}</ul>"
            for folder, items in sorted(folders.items())
        )
        left = [f"Note: {e(t)}" for t in notes.locked] + left_boards
        missing = [f"Picture or file of a note: {e(n)} (missing or locked)" for n in notes.missing]
        if notes.beyond:
            missing.insert(
                0,
                f"<strong>{notes.beyond} notes are not in this export: it holds at most"
                f" {len(notes.files) + len(notes.locked)}.</strong>",
            )
        missing += [f"File: {e(n)}" for n in lost]
        now = self._clock.now().astimezone(self._tz()).strftime("%Y-%m-%d %H:%M")
        warning = (
            "<p><strong>This export holds locked notes and boards, readable by anyone who has"
            " the file.</strong></p>"
            if include_locked
            else ""
        )
        return (
            '<!doctype html><html lang="en"><head><meta charset="utf-8">'
            '<meta http-equiv="Content-Security-Policy" content="default-src \'none\';'
            " style-src 'unsafe-inline'\">"
            '<meta name="viewport" content="width=device-width, initial-scale=1">'
            "<title>Personal OS export</title><style>"
            "body{font-family:system-ui,sans-serif;line-height:1.5;max-width:52rem;"
            "margin:2rem auto;"
            "padding:0 1rem;color:#222}h2{border-bottom:1px solid #ccc;margin-top:2rem}"
            "h3{font-size:1rem;margin-bottom:0}</style></head><body>"
            f"<h1>Personal OS export</h1><p>Made on {e(now)}. Unpack the zip first, then open the"
            " links. Notes are Markdown text files, tables open in Excel.</p>"
            f"{warning}<p><strong>{e(NOT_A_BACKUP)}</strong></p>"
            f"<p>Not in it: {e(not_included())}.</p>"
            + section(
                "Tables",
                [
                    f"{link(p, n.capitalize())}: {count} row{'' if count == 1 else 's'}"
                    for p, n, count in tables
                ],
            )
            + section("Boards", board_items)
            + f"<h2>Notes ({len(notes.files)})</h2>{note_list or '<p>None.</p>'}"
            + section("Files", [link(p, t) for p, t in files])
            + section("Files kept with notes", [link(p, t) for p, t in notes.kept.items()])
            + section("Scratch pads and prompt book", [link(p, t) for p, t in pages])
            + section("Left out: locked", left, "Nothing was left out because it is locked.")
            + (section("Missing", missing) if missing else "")
            + "</body></html>"
        )
