"""Markdown vault export / import, Obsidian-compatible (B-031).

Export: a zip with one ``.md`` file per note in the folder of its home (``vault_homes``), YAML
front matter (kind, tags, dates, id, home) and the body with ``[[links]]`` unescaped, so
the zip opens as an Obsidian vault. Import: a vault zip or single ``.md``
files; titles come from front matter or the file name, links resolve by title.
Nothing is written to disk on import except pictures (stored like pasted ones); archives
are size-capped, only ``.md`` notes and PNG/JPEG/GIF/WebP pictures are read.

Import never overwrites newer work silently: a note that was edited here after the file
was exported is kept as it is (or imported as a copy, if asked), and ``dry_run`` lists what
an import would do so the person can confirm first.
"""

from __future__ import annotations

import codecs
import io
import json
import posixpath
import re
import zipfile
import zlib
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import unquote

from ppos.application.note_properties import NotePropertyService, shown_as_text
from ppos.application.notes import NoteService
from ppos.application.ports import NoteQuery, UnitOfWork, UnitOfWorkFactory
from ppos.application.task_links import boxes_as_tasks, refs_in
from ppos.application.vault_homes import INBOX, HomeFinder, HomeFolders, wanted_home
from ppos.domain.boards import MAX_IMAGE, MIME, image_ext
from ppos.domain.file_names import file_name, fit_path
from ppos.domain.note_homes import Placement
from ppos.domain.note_properties import (
    Property,
    PropertyType,
    Value,
    shown,
    value_from_yaml,
    yaml_key,
)
from ppos.domain.notes import Note, NoteKind, inline_tags
from ppos.domain.pictures import MAX_FILE_BYTES, note_file_at, shown_name
from ppos.domain.task_links import task_ids, without_box_letters
from ppos.domain.wikilinks import code_ranges, retarget_links, title_key
from ppos.shared.clock import Clock
from ppos.shared.errors import LockedError, ValidationError
from ppos.shared.text import decode_text

# what one import takes, zipped and unpacked: an export holds every picture and file, so it is large
MAX_IMPORT = 2 * 1024**3
TOO_LARGE_TO_IMPORT = (
    "that is too large to import: 2 GB at most, zipped or unpacked. Unzip it and import it "
    "in parts, each zipped with its attachments folder."
)
MAX_NOTES_TOTAL = 200 * 1024 * 1024  # the text of all notes, unpacked
MAX_EXPORTED = 100_000  # notes in one export
MAX_FILE = 2 * 1024 * 1024
MAX_FILES = 5000
FOLDERS = {  # the folder says the kind of a file that does not (and in exports made before homes)
    NoteKind.GENERAL: "Notes",
    NoteKind.JOURNAL: "Journal",
    NoteKind.MEETING: "Meetings",
    NoteKind.TECHNICAL: "Technical",
    NoteKind.PROJECT: "Projects",
    NoteKind.IDEA: "Ideas",
    NoteKind.LEARNING: "Learning",
    NoteKind.CAREER_EVIDENCE: "Career evidence",
    NoteKind.TEMPLATE: "Templates",
}
_KIND_BY_FOLDER = {v.casefold(): k for k, v in FOLDERS.items()}
_KIND_BY_FOLDER.update(
    {"daily": NoteKind.JOURNAL, "daily notes": NoteKind.JOURNAL, "journals": NoteKind.JOURNAL}
)
_DAY_STEM = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_IMAGE_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
# the address of a stored picture or kept file where a link has it: whatever its words are
_API_FILE = re.compile(r"(?<=\]\()/api/notes/files/([0-9a-f]{64}\.[a-z0-9]{1,10})(?=[\s)])")
_MD_IMAGE = re.compile(r"!\[((?:\\.|[^\]\\])*)\]\(([^)\s]+?)(\s+\"[^\"]*\")?\)")
_EMBED_IMAGE = re.compile(
    r"!\[\[([^\]|#]+?\.(?:png|jpe?g|gif|webp))(?:\|([^\]]*))?\]\]", re.IGNORECASE
)
# What a link names, as ``[name](attachments/x.pdf)`` or ``[name](<files/a b.pdf>)`` write it
_LINKED = re.compile(r"(?<=\]\()(?:<[^<>\n]+>|[^)\s]+?)(?=(?:\s+\"[^\"]*\")?\))")
# Obsidian's ``![[x.pdf]]`` shows a file inside the note; here it comes in as a link to the file
_EMBED_FILE = re.compile(r"!\[\[([^\]|#]+?\.[A-Za-z0-9]{1,10})(?:\|[^\]]*)?\]\]")
_WORDS = r"(?:\\.|[^\[\]\\]|\[(?:\\.|[^\[\]\\])*\])*"  # of a link: brackets two deep
_KEPT_WORDS = re.compile(rf"(?<![!\\])\[({_WORDS})\](?=\(/api/notes/files/)")
_KEPT_LINK = re.compile(
    rf"(?<![!\\])\[({_WORDS})\]\(/api/notes/files/([0-9a-f]{{64}}\.[a-z0-9]{{1,10}})"
)
_SIZE = re.compile(r"\d+(?:x\d+)?")
NEWER_GRACE = timedelta(seconds=2)
_ESCAPED_LINK = re.compile(r"\\\[\\\[(.+?)\\\]\\\]")
_ESCAPED_CALLOUT = re.compile(r"^((?:>[ \t]?)+)\\\[!([A-Za-z]+)\\\]", re.MULTILINE)
_FRONT = re.compile(r"^---\r?\n(.*?)\r?\n---\r?\n?", re.DOTALL)
# what a file's front matter says about the note itself (the rest is the person's own: kept)
_OWN_KEYS = frozenset({"title", "kind", "tags", "date", "created", "updated", "starred"})
# a top-level key; a property's may have spaces or other letters, or be quoted
_KEY_LINE = re.compile(
    r"""^([A-Za-z_][\w-]*)\s*:|^("(?:\\.|[^"\\])*"|'[^']*'|[^\s#\-"'\[{][^:]*?)\s*:(?=\s|$)"""
)
_QUOTED = re.compile(r"""^(?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*')""")
_QUOTED_ANY = re.compile(r""""(?:\\.|[^"\\])*"|'(?:''|[^'])*'""")
_DUP_SUFFIX = re.compile(r" \(\d+\)$")


def _not_taken_back(entries: list[zipfile.ZipInfo]) -> str:
    """The import's limits, said when an export passes one (in plain ASCII: it goes in a header)."""
    notes = [i for i in entries if i.filename.lower().endswith(".md")]
    zipped = sum(i.compress_size for i in entries)
    if max(zipped, sum(i.file_size for i in entries)) > MAX_IMPORT:
        return (
            "This export is over 2 GB, more than one import takes: unzip it and import it "
            "in parts, each zipped with its attachments folder."
        )
    if len(notes) > MAX_FILES or sum(i.file_size for i in notes) > MAX_NOTES_TOTAL:
        return (
            f"One import takes {MAX_FILES} notes and 200 MB of text: unzip this export and import "
            "it folder by folder, each zipped with the attachments folder."
        )
    large = sum(i.file_size > MAX_FILE for i in notes)
    if large:
        return (
            f"{large} note(s) are over 2 MB of text: the import leaves them out. Their files are "
            "in this export."
        )
    return ""


def _outside_code(pattern: re.Pattern[str], body: str) -> list[re.Match[str]]:
    """The matches that are not in code: what is written there is shown, not followed."""
    code = code_ranges(body)
    return [m for m in pattern.finditer(body) if not any(a <= m.start() < b for a, b in code)]


def _sub_outside_code(
    pattern: re.Pattern[str], change: Callable[[re.Match[str]], str], body: str
) -> str:
    out, at = [], 0
    for m in _outside_code(pattern, body):
        out += [body[at : m.start()], change(m)]
        at = m.end()
    return "".join(out) + body[at:]


def obsidian_body(body: str) -> str:
    """The editor may store ``\\[\\[link\\]\\]`` and ``> \\[!tip\\]``; Obsidian wants
    ``[[link]]`` (and ``![[embed]]``) and ``> [!tip]`` callouts."""
    body = _ESCAPED_LINK.sub(lambda m: "[[" + m.group(1).replace("\\|", "|") + "]]", body)
    return _ESCAPED_CALLOUT.sub(lambda m: f"{m.group(1)}[!{m.group(2)}]", body)


def _yaml_str(s: str) -> str:
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def split_front(body: str) -> tuple[str, str]:
    """A body's own leading ``---`` YAML block (verbatim, with its fences) and the rest."""
    m = _FRONT.match(body)
    if not m:
        return "", body
    inner = m.group(1).splitlines()
    if not all(re.match(r"^(\s*$|\s*#|\s+\S|\s*-\s|[A-Za-z_][\w-]*\s*:)", ln) for ln in inner):
        return "", body  # not YAML: a horizontal rule or two
    return body[: m.end()], body[m.end() :]


def _front_blocks(front: str) -> list[tuple[str | None, list[str]]]:
    """The lines of a front-matter block grouped by top-level key."""
    m = _FRONT.match(front)
    blocks: list[tuple[str | None, list[str]]] = []
    for ln in m.group(1).splitlines() if m else []:
        k = _KEY_LINE.match(ln)
        if k:
            blocks.append((_unquote(k.group(1) or k.group(2)).casefold(), [ln]))
        elif blocks:
            blocks[-1][1].append(ln)
        else:
            blocks.append((None, [ln]))
    return blocks


def to_markdown(
    n: Note,
    body: str | None = None,
    aliases: list[str] | None = None,
    home: list[str] | None = None,
    props: list[tuple[str, str]] | None = None,
) -> str:
    """One note as a vault file. Front matter the note itself carries (aliases, cssclasses, its
    own ``created:``…) is merged with ours into exactly one block, and the person's keys are kept
    verbatim: where we would have written a key they already use, ours is written as ``ppos_<key>``
    instead, and their ``tags`` are merged into the note's tags."""
    own, rest = split_front(obsidian_body(n.body if body is None else body))
    user = _front_blocks(own)
    taken = {k for k, _ in user if k}

    def key(name: str) -> str:
        return f"ppos_{name}" if name in taken else name

    kept_tags = clean_tags(_as_list(parse_markdown(own)[0].get("tags"))) if own else []
    tags = [*n.tags, *(t for t in kept_tags if t not in n.tags)]
    lines = ["---", f"{key('title')}: {_yaml_str(n.title)}", f"{key('kind')}: {n.kind.value}"]
    if tags:
        lines.append("tags:")
        lines += [f"  - {t}" for t in tags]
    if n.note_date:
        lines.append(f"{key('date')}: {n.note_date.isoformat()}")
    if n.starred:
        lines.append(f"{key('starred')}: true")
    lines += [
        f"{key('created')}: {n.created_at.isoformat()}",
        f"{key('updated')}: {n.updated_at.isoformat()}",
    ]
    lines.append(f"ppos_id: {n.id}")
    lines += home or []  # where it lives (ppos_home…)
    # property values under their names; a key the note's own front matter has wins
    mine = {k for k, _ in _front_blocks(obsidian_body(n.body if body is None else body))}
    lines += [f"{yaml_key(k)}: {v}" for k, v in props or [] if k.casefold() not in mine]
    # which plain keys above are ours: on import only these are the note's own data; a `date:`
    # (or any other key) the person wrote themselves is theirs and stays in the note
    written = [
        name
        for name, on in (
            ("title", True),
            ("kind", True),
            ("date", bool(n.note_date)),
            ("starred", n.starred),
            ("created", True),
            ("updated", True),
        )
        if on and key(name) == name
    ]
    lines.append(f"ppos_keys: [{', '.join(written)}]")
    extra = [b for b in user if b[0] != "tags" and not (b[0] or "").startswith("ppos_")]
    if aliases:  # the real title, when the file name had to differ from it
        kept = [b for b in extra if b[0] in ("aliases", "alias")]
        old = _as_list(parse_markdown(own)[0].get("aliases")) if kept else []
        values = [*aliases, *(a for a in old if a not in aliases)]
        extra = [b for b in extra if b[0] not in ("aliases", "alias")]
        lines.append("aliases:")
        lines += [f"  - {_yaml_str(a)}" for a in values]
    for _key, block in extra:
        lines += block
    lines += ["---", ""]
    return "\n".join(lines) + rest.lstrip("\n").rstrip() + "\n"


def parse_markdown(text: str) -> tuple[dict[str, object], str]:
    """Front matter (a small, safe YAML subset) and the body."""
    meta: dict[str, object] = {}
    m = _FRONT.match(text)
    if not m:
        return meta, text
    key: str | None = None
    for raw in m.group(1).splitlines():
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        item = re.match(r"^\s+-\s*(.*)$", raw)
        if item and key:
            existing = meta.get(key)
            values = existing if isinstance(existing, list) else []
            values.append(_unquote(item.group(1)))
            meta[key] = values
            continue
        kv = re.match(r"^([A-Za-z_][\w-]*):\s*(.*)$", raw)
        if not kv:
            continue
        key, value = kv.group(1).lower(), kv.group(2).strip()
        if value.startswith("[") and value.endswith("]"):
            meta[key] = [_unquote(v) for v in value[1:-1].split(",") if v.strip()]
        else:
            meta[key] = _unquote(value) if value else []
    return meta, text[m.end() :]


def _unquote(v: str) -> str:
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
        v = v[1:-1].replace('\\"', '"').replace("\\\\", "\\")
    return v


def _as_list(raw: object) -> list[str]:
    """A front-matter value as a list: a YAML list, or "a, b" / "a b" text."""
    items = raw if isinstance(raw, list) else re.split(r"[,\s]+", str(raw)) if raw else []
    return [str(i).strip() for i in items if str(i).strip()]


def clean_tags(raw: list[str]) -> list[str]:
    out: dict[str, None] = {}
    for t in raw:
        tag = t.strip().lstrip("#").lower()
        if tag and len(tag) <= 80 and re.fullmatch(r"[\w/-]+", tag):
            out.setdefault(tag, None)
    return list(out)


@dataclass
class ImportResult:
    created: list[str] = field(default_factory=list)  # titles
    updated: list[str] = field(
        default_factory=list
    )  # existing notes (same ppos_id) brought up to date
    skipped: list[str] = field(default_factory=list)  # identical note already here
    renamed: list[str] = field(default_factory=list)  # "A -> A (2)": the title was already taken
    values: list[str] = field(default_factory=list)  # a value kept or replaced, in words
    kept_local: list[str] = field(
        default_factory=list
    )  # edited here after the file was exported: left as it is
    conflicts: list[str] = field(
        default_factory=list
    )  # same note, both sides differ and the file has no date to tell which is newer
    errors: list[str] = field(default_factory=list)
    attachments_skipped: int = 0  # files that are neither notes nor pictures (not imported)
    attachments_imported: int = 0  # pictures stored for the notes that use them
    places: list[str] = field(default_factory=list)  # projects and areas made for the notes
    dry_run: bool = False  # nothing was written: this is what an import would do


@dataclass
class _Entry:
    path: str
    stem: str
    title: str
    body: str
    meta: dict[str, object]
    kind: NoteKind
    tags: list[str]
    note_id: str | None
    file_updated: datetime | None = None
    starred: bool = False
    note_date: date | None = None
    bom: bool = False  # the file started with a byte-order mark: kept on the note
    crlf: bool = False  # the file used Windows line endings: kept on the note
    # decided by the plan
    action: str = "create"  # create | update | skip | keep | conflict
    final_title: str = ""
    body_key: str = ""
    home: Placement = INBOX
    from_id: str | None = None  # the file's ppos_id, also when a new note is made of it
    values: dict[str, Value] = field(default_factory=dict)  # property id -> value


def layout_of(body: str) -> tuple[bool, bool]:
    """(starts with a byte-order mark, uses Windows line endings) for a note body."""
    crlf = body.count("\r\n")
    return body.startswith("\ufeff"), crlf > 0 and crlf >= body.count("\n") - crlf


def plain_text(body: str) -> str:
    """A body without a byte-order mark and with ``\\n`` line endings."""
    return body.removeprefix("\ufeff").replace("\r\n", "\n")


def with_layout(text: str, bom: bool, crlf: bool) -> str:
    return ("\ufeff" if bom else "") + (text.replace("\n", "\r\n") if crlf else text)


def _when(value: object) -> datetime | None:
    try:
        d = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def _front_signature(body: str) -> tuple[dict[str, object], str]:
    """A body as its front-matter *data* (not its layout: order, quoting, list style) and its text.
    Tags are left out (they merge into the note's tags) and so are our own ``ppos_*`` keys."""
    own, rest = split_front(obsidian_body(plain_text(body)))
    meta = parse_markdown(own)[0] if own else {}
    return {
        k: v for k, v in meta.items() if k != "tags" and not k.startswith("ppos_")
    }, rest.strip()


def _new_values(e: _Entry, have: dict[str, Value], props: dict[str, Property]) -> list[str]:
    """The properties the file has another value for than the note."""
    return [i for i, v in e.values.items() if i not in have or shown(props[i], have[i]) != v]


def _words(prop: Property, value: Value, people: dict[str, str]) -> str:
    if prop.type == PropertyType.YESNO:
        return "yes" if value else "no"
    if prop.type == PropertyType.PERSON:
        return people.get(str(value), "a person who is gone")
    return shown_as_text(prop, value)


def _kept(title: str, name: str, here: str | None, there: str) -> str:
    mine = "nothing here" if here is None else f"kept “{here}”"
    return f"{title} · {name}: {mine}, the file has “{there}”"


def _runs_on(lines: list[str]) -> bool:
    """A key's quoted or bracketed value that its own lines do not close: where the next keys
    begin is then not clear."""
    m = _KEY_LINE.match(lines[0])
    if m is None:
        return False
    text = "\n".join([lines[0][m.end() :].strip(), *lines[1:]])
    if text[:1] in ('"', "'"):
        return not _QUOTED.match(text)
    if text[:1] in ("[", "{"):
        bare = _QUOTED_ANY.sub("", text)
        return bare.count("[") > bare.count("]") or bare.count("{") > bare.count("}")
    return False


def _without_props(body: str, names: set[str]) -> tuple[str, dict[str, str]]:
    """A body without the front-matter lines that name a property, and those lines: a value,
    read or not, does not make a note another note."""
    body = obsidian_body(body).strip()
    front, rest = split_front(body)
    own: list[str] = []
    lines: dict[str, str] = {}
    for key, block in _front_blocks(front):
        kept = [x.rstrip() for x in block if x.strip() and not x.lstrip().startswith("#")]
        if key in names:
            lines[key] = "\n".join(kept)
        else:
            own += kept
    return "\n".join(own) + "\n" + rest.strip(), lines


@dataclass
class _Same:
    """What a file that would make a new note is compared with."""

    names: dict[str, str]  # property name, casefolded -> id
    props: dict[str, Property]
    fitter: _Fitter
    # (title, body) -> the values and the property lines of each note that was here
    before: dict[tuple[str, str], list[tuple[dict[str, Value], dict[str, str]]]]
    run: set[tuple[str, str, str]] = field(default_factory=set)  # made by this import

    def add(self, title: str, body: str, values: dict[str, Value]) -> None:
        bare, lines = _without_props(body, set(self.names))
        key = (_DUP_SUFFIX.sub("", title_key(title)), bare)
        self.before.setdefault(key, []).append((values, lines))

    def missing(self, have: list[tuple[dict[str, Value], dict[str, str]]], e: _Entry) -> list[str]:
        """The values of the file that none of these notes has, against the nearest of them."""
        _bare, lines = _without_props(e.body, set(self.names))
        people = self.fitter.people_by_id
        found: list[list[str]] = []
        for values, own in have:
            blocks: list[tuple[str | None, list[str]]] = [
                (k, block.split("\n")) for k, block in own.items()
            ]
            said = self.fitter.take(blocks, set())[0]
            out = []

            here = {self.names[k]: _after_key(block) for k, block in own.items()}
            here |= {
                i: _words(self.props[i], v, people) for i, v in values.items() if i in self.props
            }

            for i, value in e.values.items():
                prop = self.props[i]
                if said.get(i) == value or (i in values and shown(prop, values[i]) == value):
                    continue
                there = _words(prop, value, people)
                out.append(_kept(e.title, prop.name, here.get(i), there))
            for key, line in lines.items():
                if own.get(key) != line:
                    ident = self.names[key]
                    name = self.props[ident].name
                    out.append(_kept(e.title, name, here.get(ident), _after_key(line)))
            found.append(out)
        return min(found, key=len)


def _after_key(block: str) -> str:
    """What a property's front-matter lines say, without the key."""
    m = _KEY_LINE.match(block)
    return " ".join(block[m.end() if m else 0 :].split())


class _Fitter:
    """Which front-matter lines are the values of properties that are here."""

    def __init__(self, uow: UnitOfWork) -> None:
        self.props = {p.id: p for p in uow.note_properties.properties()}
        self._by_name = {p.name.casefold(): p for p in self.props.values()}
        names: dict[str, list[str]] = {}
        people = uow.people.find()
        self.people_by_id = {p.id: p.name for p in people}
        for person in people:
            names.setdefault(person.name.casefold(), []).append(person.id)
        # two people of one name: the line stays in the text
        self._people = {name: ids[0] for name, ids in names.items() if len(ids) == 1}

    def take(
        self, blocks: list[tuple[str | None, list[str]]], keep: set[str | None]
    ) -> tuple[dict[str, Value], list[int]]:
        """The values, and which blocks they are. ``keep``: keys that stay in the text."""
        values: dict[str, Value] = {}
        taken: list[int] = []
        for at, (key, lines) in enumerate(blocks):
            prop = self._by_name.get(key or "")
            if prop is None or key in keep or prop.id in values:
                continue
            if any(x.strip() and not x.lstrip().startswith("#") for x in lines[1:]):
                continue  # a list or a longer value
            m = _KEY_LINE.match(lines[0])
            assert m is not None
            value = value_from_yaml(prop, lines[0][m.end() :], self._people)
            if value is not None:
                values[prop.id] = value
                taken.append(at)
        return values, taken


def _same_note(current: Note, e: _Entry, living: set[str]) -> bool:
    """Would importing this file change the note? Not when only the front matter's layout differs
    (an export re-quotes and reorders it) and the file brings no new title, kind, date or tag."""
    if current.title != e.title or current.kind != e.kind:
        return False
    if e.note_date and e.note_date != current.note_date:
        return False
    effective = {
        *current.tags,
        *clean_tags(_as_list(parse_markdown(split_front(current.body)[0])[0].get("tags"))),
        *inline_tags(current.body),
    }
    if not set(e.tags) <= effective:
        return False
    # the box letters of lines tied to a living task are that task's business, not a change
    return _front_signature(without_box_letters(current.body, living.__contains__)) == (
        _front_signature(without_box_letters(e.body, living.__contains__))
    )


@dataclass
class NotesWritten:
    files: list[tuple[str, str]] = field(default_factory=list)  # path in the zip, title
    locked: list[str] = field(default_factory=list)  # titles of the locked notes left out
    missing: list[str] = field(default_factory=list)  # pictures whose file is not there
    beyond: int = 0  # notes past MAX_EXPORTED, not written
    kept: dict[str, str] = field(default_factory=dict)  # a kept file in the zip -> its name


class VaultService:
    def __init__(
        self,
        notes: NoteService,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        properties: NotePropertyService,
    ) -> None:
        self._notes = notes
        self._properties = properties
        self._uow = uow_factory
        self._clock = clock

    def _living(self, *texts: str) -> set[str]:
        """The task ids of these texts whose task is here and not deleted."""
        ids = list(dict.fromkeys(i for text in texts for i in task_ids(text)))
        if not ids:
            return set()
        with self._uow.read() as uow:
            return {i for i, ref in refs_in(uow, ids).items() if ref.deleted_at is None}

    def export_zip(self) -> bytes:
        return self.export_zip_counted()[0]

    def export_zip_counted(self) -> tuple[bytes, int]:
        """The vault zip, and how many locked notes were left out of it."""
        return self.export_zip_checked()[:2]

    def export_zip_checked(self) -> tuple[bytes, int, str]:
        """The same, and what of it the import here would not take back ("" when all of it)."""
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            out = self.write_notes(z)
            locked = len(out.locked)
            trouble = _not_taken_back(z.infolist())
            z.writestr(
                "README.txt",
                "Personal OS notes\n\nExported as an Obsidian-compatible vault: one Markdown file"
                " per note in the folder of its place (Inbox, Projects, Areas, Library, Archive),"
                " [[links]] by file name, metadata in front matter, pictures in attachments/.\n"
                + (
                    f"\n{locked} locked note(s) are not included: remove their lock to export"
                    " them.\n"
                    if locked
                    else ""
                )
                + (
                    f"\n{out.beyond} note(s) beyond the first {MAX_EXPORTED} are not included.\n"
                    if out.beyond
                    else ""
                )
                + (f"\n{trouble}\n" if trouble else ""),
            )
        return buf.getvalue(), locked, trouble

    def write_notes(
        self,
        z: zipfile.ZipFile,
        *,
        prefix: str = "",
        include_locked: bool = False,
        relative_pictures: bool = False,
    ) -> NotesWritten:
        """Every note as a Markdown file in ``z`` under ``prefix``, with its pictures.

        Locked notes are left out, unless ``include_locked``: then the lock must be open (423
        otherwise) and they are written readable. ``relative_pictures`` points picture links at
        the pictures from the note's own folder, for readers that do not know a vault."""
        everything = self._notes.find(NoteQuery(limit=MAX_EXPORTED))
        written = NotesWritten()
        written.beyond = max(0, self._notes.count(NoteQuery()) - len(everything))
        notes = []
        for n in everything:
            if not n.locked:
                notes.append(n)
            elif not include_locked:
                written.locked.append(n.title)
            else:
                opened = self._notes.get(n.id)
                if opened.sealed:
                    raise LockedError("locked — enter your password to open it")
                notes.append(opened)
        used: set[str] = set()
        paths: dict[str, tuple[str, str]] = {}  # note id -> (path, file stem)
        # find() lists ties newest insert first: reversed + a stable sort = creation order.
        notes = sorted(reversed(notes), key=lambda x: x.created_at)
        with self._uow.read() as uow:
            folders = HomeFolders(uow, file_name)
        homes = {n.id: folders.of(n) for n in notes}
        for n in notes:
            base = f"{homes[n.id].folder}/{file_name(n.title)}"
            if prefix:  # not the vault: its folders must stay as the homes are named
                base = fit_path(base, len(prefix))
            path, i = f"{base}.md", 2
            while path.casefold() in used:
                path, i = f"{base} ({i}).md", i + 1
            used.add(path.casefold())
            paths[n.id] = (path, path.rsplit("/", 1)[1][:-3])
        # [[Title]] must name the *file*: Obsidian resolves links by file name. A title that
        # had to be changed (forbidden characters, duplicates) is kept as the link's text.
        stem_for: dict[str, str] = {}
        for n in sorted(notes, key=lambda x: x.updated_at, reverse=True):  # the newest wins a tie
            stem_for.setdefault(title_key(n.title), paths[n.id][1])
        pictures: set[str] = set()  # written as they come: they are not all held twice
        for n in notes:
            path, stem = paths[n.id]
            bom, crlf = layout_of(n.body)  # a note keeps its byte-order mark and line endings
            with self._uow.read() as uow:  # a tied line leaves with its box as the task is
                ticked = boxes_as_tasks(uow, plain_text(n.body), n.updated_at)
            body = retarget_links(ticked, lambda t: stem_for.get(title_key(t)))
            up = "../" * path.count("/") if relative_pictures else ""
            body = self._pictures_out(
                body, z, prefix, pictures, up, written.missing, include_locked
            )
            aliases = [n.title] if stem != n.title else None
            folder = path.rsplit("/", 1)[0]
            front = [
                f'ppos_folder: "{folder}"' if prefix and line.startswith("ppos_folder:") else line
                for line in homes[n.id].front
            ]
            values = self._properties.written(n)
            text = to_markdown(n, obsidian_body(body), aliases, front, values)
            for m in _outside_code(_KEPT_LINK, ticked):
                name = m.group(2)
                if name in pictures and name.rsplit(".", 1)[1] not in MIME:
                    words = shown_name(re.sub(r"\\(.)", r"\1", m.group(1)))
                    written.kept.setdefault(f"{prefix}attachments/{name}", words)
            z.writestr(prefix + path, with_layout(text, bom, crlf).encode("utf-8"))
            written.files.append((prefix + path, n.title))
        return written

    def _pictures_out(
        self,
        body: str,
        z: zipfile.ZipFile,
        prefix: str,
        pictures: set[str],
        up: str,
        missing: list[str],
        include_locked: bool,
    ) -> str:
        """Stored picture links become ``attachments/<hash>.png``; the files go in the zip."""

        def swap(m: re.Match[str]) -> str:
            name = note_file_at(m.group(0))
            if name is None:
                return m.group(0)
            if name not in pictures:
                try:
                    data = self._notes.attachment(name)[0]
                except LockedError:
                    if include_locked:  # the lock closed under the export
                        raise
                    missing.append(name)  # with the lock shut nobody can say which it is
                    return m.group(0)
                except Exception:  # missing file: leave the link as it is
                    missing.append(name)
                    return m.group(0)
                z.writestr(f"{prefix}attachments/{name}", data)
                pictures.add(name)
            return f"{up}attachments/{name}"

        # the usual address first, then one written some other way that opens the same file
        return _LINKED.sub(swap, _API_FILE.sub(swap, body))

    # ------------------------------------------------------------------ import
    def import_files(
        self, filename: str, data: bytes | Path, *, dry_run: bool = False, newer: str = "keep"
    ) -> ImportResult:
        """Import a vault. ``dry_run`` only reports. ``newer`` says what to do with a note that was
        edited here after the file was exported: ``keep`` (default), ``copy`` (import the file as
        "… (from vault)") or ``overwrite``."""
        if newer not in ("keep", "copy", "overwrite"):
            raise ValidationError("newer must be keep, copy or overwrite")
        source: Path | io.BytesIO
        if isinstance(data, Path):
            size, source = data.stat().st_size, data
            with data.open("rb") as f:
                start = f.read(4)
        else:
            size, source, start = len(data), io.BytesIO(data), data[:4]
        if size > MAX_IMPORT:
            raise ValidationError(TOO_LARGE_TO_IMPORT)
        result = ImportResult(dry_run=dry_run)
        files: list[tuple[str, bytes]] = []
        pictures: dict[str, zipfile.ZipInfo] = {}  # read one at a time, when it is stored
        others: dict[str, zipfile.ZipInfo] = {}  # other files: taken when a note links to them
        z: zipfile.ZipFile
        if start == b"PK\x03\x04":
            try:
                z = zipfile.ZipFile(source)
            except zipfile.BadZipFile as exc:
                raise ValidationError("the zip file is damaged") from exc
            visible = [
                i
                for i in z.infolist()
                if not i.is_dir()
                and not any(p.startswith(".") for p in i.filename.split("/"))  # .obsidian, .trash
            ]
            members = [i for i in visible if i.filename.lower().endswith(".md")]
            images = [
                i
                for i in visible
                if posixpath.splitext(i.filename.lower())[1] in _IMAGE_EXT
                and i.file_size <= MAX_IMAGE
            ]
            others = {
                i.filename: i
                for i in visible
                if posixpath.splitext(i.filename.lower())[1] not in _IMAGE_EXT | {".md"}
            }
            result.attachments_skipped = len(visible) - len(members) - len(images)
            if sum(i.file_size for i in visible) > MAX_IMPORT:
                raise ValidationError(TOO_LARGE_TO_IMPORT)
            if len(members) > MAX_FILES:
                raise ValidationError(f"at most {MAX_FILES} notes per import")
            if sum(i.file_size for i in members) > MAX_NOTES_TOTAL:
                raise ValidationError("the archive expands to too much data")
            for i in members:
                if i.file_size > MAX_FILE:
                    result.errors.append(f"{i.filename}: larger than 2 MB, not imported")
                    continue
                files.append((i.filename, z.read(i)))
            for i in images:
                pictures[i.filename] = i
        elif filename.lower().endswith(".md"):
            if size > MAX_NOTES_TOTAL:
                raise ValidationError("that note is too large to import")
            files.append((filename, data.read_bytes() if isinstance(data, Path) else data))
        else:
            raise ValidationError("import a vault .zip or a .md file")

        existing = self._notes.find(NoteQuery(limit=100_000))
        by_id = {n.id: n for n in existing}
        with self._uow.read() as uow:
            fitter = _Fitter(uow)
            have = uow.note_properties.values_of(by_id)
        entries = self._parse_entries(files, result, by_id, fitter)
        self._resolve_aliases(entries)
        taken = {title_key(n.title) for n in existing}
        names = {p.name.casefold(): p.id for p in fitter.props.values()}
        same = _Same(names, fitter.props, fitter, {})
        for n in existing:
            same.add(n.title, n.body, have.get(n.id, {}))
        finder = HomeFinder(self._uow, self._clock)
        for e in entries:
            try:
                self._plan(e, result, by_id, taken, same, newer, have, fitter.props)
                if e.action == "create":  # a note that is already here stays where its owner has it
                    want = wanted_home(e.path.split("/")[:-1], e.meta, finder.vault_names)
                    e.home = finder.find(want, dry_run=dry_run)
            except Exception as exc:  # one bad file must not stop the import
                result.errors.append(f"{e.path}: {exc}")
                e.action = "skip-error"
        result.places = finder.made
        self._retarget_paths(entries)
        stored = self._store_pictures(z, pictures, dry_run, result) if pictures else {}
        kept = self._store_files(z, entries, others, dry_run, result) if others else {}
        if not dry_run:
            for e in entries:
                if e.action in ("create", "update"):
                    e.body = self._pictures_in(e.body, e.path, stored)
                    e.body = self._files_in(e.body, e.path, kept)
        for e in entries:
            if e.action in ("create", "update", "values") and not dry_run:
                try:
                    self._apply(e, by_id, result, newer == "overwrite")
                except Exception as exc:
                    result.errors.append(f"{e.path}: {exc}")
        return result

    # ------------------------------------------------------------------ import steps
    def _parse_entries(
        self,
        files: list[tuple[str, bytes]],
        result: ImportResult,
        by_id: dict[str, Note],
        fitter: _Fitter,
    ) -> list[_Entry]:
        entries: list[_Entry] = []
        for path, raw in files:
            text = decode_text(raw)
            if text is None:
                result.errors.append(f"{path}: not text")
                continue
            bom = raw.startswith(codecs.BOM_UTF8)
            crlf = text.count("\r\n")
            crlf_style = crlf > 0 and crlf >= text.count("\n") - crlf
            text = text.replace("\r\n", "\n")
            meta, body = parse_markdown(text)
            fm = _FRONT.match(text)
            parts = path.split("/")
            stem = parts[-1][:-3].strip() or "Untitled"
            ours = (
                "ppos_id" in meta
            )  # a file we wrote: our keys are ours unless a ppos_<key> says otherwise
            # the plain keys we wrote (newer exports list them in ppos_keys; older ones wrote all)
            owned = (
                set(_as_list(meta.get("ppos_keys")))
                if "ppos_keys" in meta
                else {"title", "kind", "date", "created", "updated", "starred"}
                if ours
                else {"title", "kind"}
            )

            def mine(name: str, _meta: dict[str, object] = meta, _owned: set[str] = owned) -> bool:
                return f"ppos_{name}" not in _meta and name in _owned

            def val(name: str, _meta: dict[str, object] = meta) -> object:
                return _meta.get(f"ppos_{name}") or _meta.get(name)

            title = (
                " ".join(
                    str(
                        (val("title") if mine("title") or "ppos_title" in meta else None) or stem
                    ).split()
                )
                or "Untitled"
            )
            kind_raw = str(val("kind") or "") if mine("kind") or "ppos_kind" in meta else ""
            kind = (
                NoteKind(kind_raw)
                if kind_raw in NoteKind._value2member_map_
                else _KIND_BY_FOLDER.get(parts[-2].casefold(), NoteKind.GENERAL)
                if len(parts) > 1
                else NoteKind.GENERAL
            )
            note_date: date | None = None
            raw_date = val("date") if (mine("date") or "ppos_date" in meta) else None
            if raw_date is None and kind == NoteKind.JOURNAL:
                raw_date = meta.get("date") or (stem if _DAY_STEM.match(stem) else None)
            if raw_date:
                try:
                    note_date = date.fromisoformat(str(raw_date)[:10])
                except ValueError:
                    note_date = None
            consumed = {
                "tags",
                *(k for k in ("title", "kind", "date", "created", "updated", "starred") if mine(k)),
            }
            if kind == NoteKind.JOURNAL and note_date and not ours:
                consumed.add("date")
            body = body.lstrip("\n")
            blocks = _front_blocks(fm.group(0)) if fm else []
            current = by_id.get(str(meta.get("ppos_id") or ""))
            # a key the note here has in its own front matter is the person's text, not a value
            keep = {k for k, _ in _front_blocks(obsidian_body(current.body))} if current else set()
            # from a value that is not closed on, every line stays as written
            unclear = next((i for i, b in enumerate(blocks) if _runs_on(b[1])), len(blocks))
            values, used = fitter.take(
                blocks[:unclear], keep | consumed | {k for k, _ in blocks if not k}
            )
            # front matter we do not model (aliases, cssclasses, own created:…) stays, verbatim
            extra: list[tuple[str | None, list[str]]] = []
            for at, (key, lines) in enumerate(blocks):
                if at in used:  # the line is the value now; comments under it stay
                    if notes := [x for x in lines[1:] if x.strip()]:
                        extra.append(("#", notes))
                elif key and not key.startswith("ppos_") and (at >= unclear or key not in consumed):
                    extra.append((key, lines))
            for key in ("aliases", "alias"):  # our export lists the real title there: not extra
                names = [a for a in _as_list(meta.get(key)) if title_key(a) != title_key(title)]
                extra = [b for b in extra if b[0] != key]
                if names:
                    extra.append((key, [f"{key}:", *(f"  - {_yaml_str(a)}" for a in names)]))
            if extra:
                block = "\n".join(ln for _k, blk in extra for ln in blk)
                body = f"---\n{block}\n---\n\n{body}"
            tags = clean_tags([*_as_list(meta.get("tags")), *inline_tags(body)])
            nid = str(meta["ppos_id"]) if meta.get("ppos_id") else None
            starred = (
                str(val("starred") or "").lower() == "true"
                if mine("starred") or "ppos_starred" in meta
                else False
            )
            entries.append(
                _Entry(
                    path,
                    stem,
                    title,
                    body,
                    meta,
                    kind,
                    tags,
                    nid,
                    file_updated=_when(val("updated"))
                    if mine("updated") or "ppos_updated" in meta
                    else None,
                    starred=starred,
                    note_date=note_date,
                    bom=bom,
                    crlf=crlf_style,
                    from_id=nid,
                    values=values,
                )
            )
        return entries

    @staticmethod
    def _resolve_aliases(entries: list[_Entry]) -> None:
        """``[[alias]]`` (front-matter aliases, or the file name when it differs from the title)
        becomes ``[[Title|alias]]``: the link then resolves, and still reads the same."""
        titles = {title_key(e.title) for e in entries}
        alias_of: dict[str, str] = {}
        for e in entries:
            names = [*_as_list(e.meta.get("aliases")), *_as_list(e.meta.get("alias")), e.stem]
            for a in names:
                k = title_key(a)
                if k and k not in titles and k != title_key(e.title):
                    alias_of.setdefault(k, e.title)
        if not alias_of:
            return
        for e in entries:
            e.body = retarget_links(e.body, lambda t: alias_of.get(title_key(t)))

    def _plan(
        self,
        e: _Entry,
        result: ImportResult,
        by_id: dict[str, Note],
        taken: set[str],
        same: _Same,
        newer: str,
        have: dict[str, dict[str, Value]],
        props: dict[str, Property],
    ) -> None:
        """Decide what this file becomes (and report it); nothing is written here."""
        e.final_title = e.title
        current = by_id.get(e.note_id) if e.note_id else None
        if current is not None:  # the same note (ppos_id): bring it up to date, keep its history
            if current.locked:
                result.errors.append(f"{e.path}: the note is locked, not updated")
                e.action = "skip-error"
                return
            mine = have.get(current.id, {})
            differ = _new_values(e, mine, props)
            over = newer == "overwrite"
            people = same.fitter.people_by_id

            def say(taken_text: bool) -> None:
                """What becomes of each value that differs; an empty one is filled silently."""
                for i in differ:
                    name, there = props[i].name, _words(props[i], e.values[i], people)
                    here = _words(props[i], mine[i], people) if i in mine else None
                    if here is None and taken_text:
                        continue
                    if over:
                        result.values.append(
                            f"{e.title} · {name}: was “{here}”, now “{there}” from the file"
                        )
                    else:
                        result.values.append(_kept(e.title, name, here, there))

            if _same_note(current, e, self._living(current.body, e.body)):
                say(True)
                # an empty one is filled; one that has something else only when asked to
                if differ and (over or any(i not in mine for i in differ)):
                    e.action = "values"
                    result.updated.append(e.title)
                else:
                    e.action = "keep" if differ else "skip"
                    if not differ:
                        result.skipped.append(e.title)
                return
            if e.file_updated is None:
                local_newer = None  # the file cannot say when it was exported
            else:
                local_newer = current.updated_at > e.file_updated + NEWER_GRACE
            if local_newer is not False and not over:  # edited here since (or cannot tell)
                if newer == "copy":
                    e.action, e.note_id = "create", None
                    e.title = f"{e.title} (from vault)"
                    self._plan_create(e, result, taken, same, force=True)
                    return
                say(False)
                (result.conflicts if local_newer is None else result.kept_local).append(e.title)
                e.action = "keep"
                return
            say(True)
            e.action = "update"
            result.updated.append(e.title)
            return
        self._plan_create(e, result, taken, same)

    @staticmethod
    def _plan_create(
        e: _Entry,
        result: ImportResult,
        taken: set[str],
        same: _Same,
        force: bool = False,
    ) -> None:
        e.body_key = obsidian_body(e.body).strip()
        bare, lines = _without_props(e.body, set(same.names))
        key = (_DUP_SUFFIX.sub("", title_key(e.title)), bare)
        # two files of one import that differ in a value are two notes; a note that was here
        # already is the same whatever its values are by now
        values = json.dumps([e.values, lines], sort_keys=True)
        if not force and (key in same.before or (*key, values) in same.run):
            result.skipped.append(e.title)
            if key in same.before:
                result.values += same.missing(same.before[key], e)
            e.action = "skip"
            return
        title, n = e.title, 2
        while title_key(title) in taken:  # [[links]] resolve by title: keep every title unique
            title, n = f"{e.title} ({n})", n + 1
        e.final_title = title
        e.action = "create"
        taken.add(title_key(title))
        same.run.add((_DUP_SUFFIX.sub("", title_key(title)), bare, values))
        result.created.append(title)
        if title != e.title:
            result.renamed.append(f"{e.title} → {title}")

    @staticmethod
    def _retarget_paths(entries: list[_Entry]) -> None:
        """``[[Projects/Meeting notes]]`` names a file by its folder: point it at the note that file
        became (its title may have got a "(2)"), still showing "Meeting notes"."""
        by_path: dict[str, str] = {}
        for e in entries:
            if e.action in ("create", "update", "skip", "keep") and e.final_title:
                by_path[e.path[:-3].casefold()] = e.final_title
        if not any("/" in p for p in by_path):
            return

        def resolve(target: str) -> str | None:
            if "/" not in target:
                return None
            t = "/" + target.strip().strip("/").casefold()
            hits = [title for p, title in by_path.items() if ("/" + p).endswith(t)]
            return hits[0] if len(hits) == 1 else None

        def label(target: str) -> str:
            return target.rsplit("/", 1)[-1]

        for e in entries:
            e.body = retarget_links(e.body, resolve, label)

    def _store_pictures(
        self,
        z: zipfile.ZipFile,
        pictures: dict[str, zipfile.ZipInfo],
        dry_run: bool,
        result: ImportResult,
    ) -> dict[str, str]:
        """Store the vault's pictures like pasted ones (path -> stored name)."""
        out: dict[str, str] = {}
        for path, info in pictures.items():
            data = self._member(z, info, result)
            if data is None:
                continue
            if dry_run:
                try:
                    image_ext(data)  # the type comes from the bytes: a fake .png is not a picture
                except ValidationError:
                    result.attachments_skipped += 1
                else:
                    out[path] = path
                continue
            try:
                out[path] = self._notes.save_attachment(data)
            except ValidationError:  # not really a picture: counted with the other skipped files
                result.attachments_skipped += 1
        result.attachments_imported = len(out)
        return out

    @staticmethod
    def _member(z: zipfile.ZipFile, info: zipfile.ZipInfo, result: ImportResult) -> bytes | None:
        """One picture or file of the zip; a damaged one is said and left out."""
        try:
            return z.read(info)
        except (zipfile.BadZipFile, zlib.error, EOFError):
            result.errors.append(f"{info.filename}: damaged in the zip, not imported")
            result.attachments_skipped += 1
            return None

    def _store_files(
        self,
        z: zipfile.ZipFile,
        entries: list[_Entry],
        others: dict[str, zipfile.ZipInfo],
        dry_run: bool,
        result: ImportResult,
    ) -> dict[str, str]:
        """Keep the files that the imported notes link to (path -> stored name)."""
        wanted: dict[str, None] = {}
        here = {path: path for path in others}
        for e in entries:
            if e.action not in ("create", "update"):
                continue
            find = self._finder(e.path, here)
            refs = [m.group(0) for m in _outside_code(_LINKED, e.body)]
            for ref in refs + [m.group(1) for m in _outside_code(_EMBED_FILE, e.body)]:
                if path := find(ref):
                    wanted[path] = None
        out: dict[str, str] = {}
        for path in wanted:
            if not 0 < others[path].file_size <= MAX_FILE_BYTES:
                continue  # stays counted as skipped
            name = path.rsplit("/", 1)[-1]
            if dry_run:
                out[path] = path
            elif (data := self._member(z, others[path], result)) is not None:
                out[path] = self._notes.save_file(name, data)
        result.attachments_skipped -= len(out)
        result.attachments_imported += len(out)
        return out

    def _files_in(self, body: str, note_path: str, stored: dict[str, str]) -> str:
        """Point ``[x](attachments/x.pdf)`` and ``![[x.pdf]]`` at the kept files."""
        if not stored:
            return body
        find = self._finder(note_path, stored)

        def link(m: re.Match[str]) -> str:
            name = find(m.group(0))
            return f"/api/notes/files/{name}" if name else m.group(0)

        def embed(m: re.Match[str]) -> str:
            name = find(m.group(1))
            label = m.group(1).rsplit("/", 1)[-1]
            return f"[{label}](/api/notes/files/{name})" if name else m.group(0)

        body = _sub_outside_code(_EMBED_FILE, embed, body)
        body = _sub_outside_code(_LINKED, link, body)
        # the words of a file's link are what is shown and saved: no direction or control signs
        return _sub_outside_code(_KEPT_WORDS, lambda m: f"[{shown_name(m.group(1))}]", body)

    @staticmethod
    def _finder(note_path: str, stored: dict[str, str]) -> Callable[[str], str | None]:
        """What a reference in the note at ``note_path`` names, of what came with it."""
        by_name: dict[str, str] = {}
        for path, name in stored.items():
            by_name.setdefault(path.rsplit("/", 1)[-1].casefold(), name)
        folder = note_path.rsplit("/", 1)[0] if "/" in note_path else ""

        def find(ref: str) -> str | None:
            ref = unquote(ref.strip().lstrip("<").rstrip(">"))
            if re.match(r"^[a-z][a-z0-9+.-]*:", ref, re.IGNORECASE) or ref.startswith("/"):
                return None
            for cand in (posixpath.normpath(posixpath.join(folder, ref)), ref):
                if cand in stored:
                    return stored[cand]
            return by_name.get(ref.rsplit("/", 1)[-1].casefold())

        return find

    @staticmethod
    def _pictures_in(body: str, note_path: str, stored: dict[str, str]) -> str:
        """Point ``![[pic.png]]`` and ``![](attachments/pic.png)`` at the stored pictures."""
        if not stored:
            return body
        find = VaultService._finder(note_path, stored)

        def embed(m: re.Match[str]) -> str:
            name = find(m.group(1))
            alt = m.group(1).rsplit("/", 1)[-1].rsplit(".", 1)[0]
            spec = (m.group(2) or "").strip()
            if (
                spec
            ):  # `|300` is a width (Obsidian writes it as `![alt|300](…)`); other text is the alt
                alt = f"{alt}|{spec}" if _SIZE.fullmatch(spec) else spec
            return f"![{alt}](/api/notes/files/{name})" if name else m.group(0)

        def md_image(m: re.Match[str]) -> str:
            name = find(m.group(2))
            return (
                f"![{m.group(1)}](/api/notes/files/{name}{m.group(3) or ''})"
                if name
                else m.group(0)
            )

        return _sub_outside_code(_MD_IMAGE, md_image, _sub_outside_code(_EMBED_IMAGE, embed, body))

    @staticmethod
    def _put_values(uow: UnitOfWork, note_id: str, e: _Entry, overwrite: bool) -> None:
        have = uow.note_properties.values(note_id)
        for prop, value in e.values.items():
            if overwrite or prop not in have:
                uow.note_properties.put(note_id, prop, value)

    def _apply(
        self, e: _Entry, by_id: dict[str, Note], result: ImportResult, overwrite: bool
    ) -> None:
        if e.action == "values" and e.note_id:  # the text is as it is: the note is not touched
            with self._uow() as uow:
                note = uow.notes.get(e.note_id)
                if note and not note.locked:
                    self._put_values(uow, note.id, e, overwrite)
                uow.commit()
            return
        if e.action == "update" and e.note_id:
            current = by_id[e.note_id]
            body = with_layout(e.body, e.bom, e.crlf)
            changes: dict[str, object] = {"title": e.title, "body": body, "kind": e.kind}
            if e.tags:
                changes["tags"] = sorted({*current.tags, *e.tags})
            if (
                e.note_date
                and e.note_date != current.note_date
                and (e.kind != NoteKind.JOURNAL or self._notes.journal_for(e.note_date) is None)
            ):
                changes["note_date"] = e.note_date
            self._notes.update(
                current.id,
                changes,
                force_snapshot=True,
                also=lambda uow: self._put_values(uow, current.id, e, overwrite),
            )
            by_id[current.id] = self._notes.get(current.id)
            return
        fields: dict[str, Any] = {
            "kind": e.kind,
            "tags": e.tags,
            "home": e.home.home,
            "project_id": e.home.project_id,
            "area_id": e.home.area_id,
        }
        if e.note_date and (
            e.kind != NoteKind.JOURNAL or self._notes.journal_for(e.note_date) is None
        ):
            fields["note_date"] = e.note_date
        elif e.kind == NoteKind.JOURNAL:
            fields["kind"] = NoteKind.GENERAL  # one journal per day: keep it as a note
        body = with_layout(e.body, e.bom, e.crlf)
        created = self._notes.create(
            title=e.final_title,
            body=body,
            copy_of=e.from_id,
            also=lambda uow, note: self._put_values(uow, note.id, e, True),
            **fields,
        )
        if e.starred:
            self._notes.star(created.id, True)
        by_id[created.id] = created
