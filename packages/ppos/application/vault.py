"""Markdown vault export / import, Obsidian-compatible (B-031).

Export: a zip with one ``.md`` file per note in a folder per kind, YAML front
matter (kind, tags, dates, id) and the body with ``[[links]]`` unescaped, so
the zip opens as an Obsidian vault. Import: a vault zip or single ``.md``
files; titles come from front matter or the file name, links resolve by title.
Nothing is written to disk on import; archives are size-capped and only
``.md`` members are read.
"""

from __future__ import annotations

import io
import re
import zipfile
from dataclasses import dataclass, field
from datetime import date

from ppos.application.notes import NoteService
from ppos.application.ports import NoteQuery
from ppos.domain.notes import Note, NoteKind
from ppos.domain.wikilinks import retarget_links, title_key
from ppos.shared.errors import ValidationError
from ppos.shared.text import decode_text

MAX_ARCHIVE = 50 * 1024 * 1024
MAX_FILE = 2 * 1024 * 1024
MAX_FILES = 5000
FOLDERS = {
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
_ESCAPED_LINK = re.compile(r"\\\[\\\[(.+?)\\\]\\\]")
_ESCAPED_CALLOUT = re.compile(r"^((?:>[ \t]?)+)\\\[!([A-Za-z]+)\\\]", re.MULTILINE)
_UNSAFE = re.compile(r'[\\/:*?"<>|#^\[\]\x00-\x1f]')
_FRONT = re.compile(r"^---\r?\n(.*?)\r?\n---\r?\n?", re.DOTALL)
_OWN_KEYS = frozenset({"title", "kind", "tags", "date", "created", "updated", "ppos_id"})
_KEY_LINE = re.compile(r"^([A-Za-z_][\w-]*)\s*:")
_INLINE_TAG = re.compile(r"(?<![\w/#&\]\)])#([\w][\w/-]{0,60})")
_CODE = re.compile(r"^(```|~~~).*?^\1|`[^`\n]+`", re.MULTILINE | re.DOTALL)
_DUP_SUFFIX = re.compile(r" \(\d+\)$")


def file_name(title: str) -> str:
    """A title as a portable file name (Obsidian forbids some characters)."""
    name = " ".join(_UNSAFE.sub(" ", title).split()).strip(" .")[:120]
    return name or "Untitled"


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
            blocks.append((k.group(1).lower(), [ln]))
        elif blocks:
            blocks[-1][1].append(ln)
        else:
            blocks.append((None, [ln]))
    return blocks


def to_markdown(n: Note, body: str | None = None, aliases: list[str] | None = None) -> str:
    """One note as a vault file. Front matter the note itself carries (aliases, cssclasses…)
    is merged into ours, so the file has exactly one block."""
    own, rest = split_front(obsidian_body(n.body if body is None else body))
    lines = ["---", f"title: {_yaml_str(n.title)}", f"kind: {n.kind.value}"]
    if n.tags:
        lines.append("tags:")
        lines += [f"  - {t}" for t in n.tags]
    if n.note_date:
        lines.append(f"date: {n.note_date.isoformat()}")
    lines += [f"created: {n.created_at.isoformat()}", f"updated: {n.updated_at.isoformat()}"]
    lines.append(f"ppos_id: {n.id}")
    extra = [b for b in _front_blocks(own) if b[0] not in _OWN_KEYS]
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


def inline_tags(body: str) -> list[str]:
    """``#tags`` written in the text (not in code, not headings, URLs or plain numbers)."""
    text = _CODE.sub(" ", split_front(body)[1])
    found = [m.group(1).rstrip("/-") for m in _INLINE_TAG.finditer(text)]
    return [t for t in found if t and re.search(r"[^\W\d_]", t)]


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
    errors: list[str] = field(default_factory=list)
    attachments_skipped: int = 0  # images and other non-Markdown files (not imported)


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


class VaultService:
    def __init__(self, notes: NoteService) -> None:
        self._notes = notes

    def export_zip(self) -> bytes:
        everything = self._notes.find(NoteQuery(limit=100_000))
        notes = [n for n in everything if not n.locked]  # locked notes stay encrypted here
        locked = len(everything) - len(notes)
        buf = io.BytesIO()
        used: set[str] = set()
        paths: dict[str, tuple[str, str]] = {}  # note id -> (path, file stem)
        for n in sorted(notes, key=lambda x: x.created_at):
            folder = FOLDERS.get(n.kind, "Notes")
            base = f"{folder}/{file_name(n.title)}"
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
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for n in sorted(notes, key=lambda x: x.created_at):
                path, stem = paths[n.id]
                body = retarget_links(n.body, lambda t: stem_for.get(title_key(t)))
                aliases = [n.title] if stem != n.title else None
                z.writestr(path, to_markdown(n, obsidian_body(body), aliases))
            z.writestr(
                "README.txt",
                "Personal OS notes\n\nExported as an Obsidian-compatible vault: one Markdown file"
                " per note, [[links]] by file name, metadata in front matter.\n"
                + (
                    f"\n{locked} locked note(s) are not included: remove their lock to export"
                    " them.\n"
                    if locked
                    else ""
                ),
            )
        return buf.getvalue()

    def import_files(self, filename: str, data: bytes) -> ImportResult:
        if len(data) > MAX_ARCHIVE:
            raise ValidationError("files up to 50 MB can be imported")
        result = ImportResult()
        files: list[tuple[str, bytes]] = []
        if data.startswith(b"PK\x03\x04"):
            try:
                z = zipfile.ZipFile(io.BytesIO(data))
            except zipfile.BadZipFile as exc:
                raise ValidationError("the zip file is damaged") from exc
            visible = [
                i
                for i in z.infolist()
                if not i.is_dir()
                and not any(p.startswith(".") for p in i.filename.split("/"))  # .obsidian, .trash
            ]
            members = [i for i in visible if i.filename.lower().endswith(".md")]
            result.attachments_skipped = len(visible) - len(members)
            if len(members) > MAX_FILES:
                raise ValidationError(f"at most {MAX_FILES} notes per import")
            if sum(i.file_size for i in members) > MAX_ARCHIVE * 4:
                raise ValidationError("the archive expands to too much data")
            for i in members:
                if i.file_size > MAX_FILE:
                    result.errors.append(f"{i.filename}: larger than 2 MB, not imported")
                    continue
                files.append((i.filename, z.read(i)))
        elif filename.lower().endswith(".md"):
            files.append((filename, data))
        else:
            raise ValidationError("import a vault .zip or a .md file")

        entries = self._parse_entries(files, result)
        self._resolve_aliases(entries)
        existing = self._notes.find(NoteQuery(limit=100_000))
        by_id = {n.id: n for n in existing}
        taken = {title_key(n.title) for n in existing}
        same = {
            (_DUP_SUFFIX.sub("", title_key(n.title)), obsidian_body(n.body).strip())
            for n in existing
        }
        for e in entries:
            try:
                self._import_one(e, result, by_id, taken, same)
            except Exception as exc:  # one bad file must not stop the import
                result.errors.append(f"{e.path}: {exc}")
        return result

    # ------------------------------------------------------------------ import steps
    def _parse_entries(self, files: list[tuple[str, bytes]], result: ImportResult) -> list[_Entry]:
        entries: list[_Entry] = []
        for path, raw in files:
            text = decode_text(raw)
            if text is None:
                result.errors.append(f"{path}: not text")
                continue
            text = text.replace("\r\n", "\n")
            meta, body = parse_markdown(text)
            fm = _FRONT.match(text)
            parts = path.split("/")
            stem = parts[-1][:-3].strip() or "Untitled"
            title = " ".join(str(meta.get("title") or stem).split()) or "Untitled"
            kind_raw = str(meta.get("kind") or "")
            kind = (
                NoteKind(kind_raw)
                if kind_raw in NoteKind._value2member_map_
                else _KIND_BY_FOLDER.get(parts[-2].casefold(), NoteKind.GENERAL)
                if len(parts) > 1
                else NoteKind.GENERAL
            )
            body = body.lstrip("\n")
            # front matter we do not model (aliases, cssclasses, …) stays with the note, verbatim
            extra = (
                [b for b in _front_blocks(fm.group(0)) if b[0] and b[0] not in _OWN_KEYS]
                if fm
                else []
            )
            for key in ("aliases", "alias"):  # our own export lists the real title there: not extra
                names = [a for a in _as_list(meta.get(key)) if title_key(a) != title_key(title)]
                extra = [b for b in extra if b[0] != key]
                if names:
                    extra.append((key, [f"{key}:", *(f"  - {_yaml_str(a)}" for a in names)]))
            if extra:
                block = "\n".join(ln for _k, blk in extra for ln in blk)
                body = f"---\n{block}\n---\n\n{body}"
            tags = clean_tags([*_as_list(meta.get("tags")), *inline_tags(body)])
            nid = str(meta["ppos_id"]) if meta.get("ppos_id") else None
            entries.append(_Entry(path, stem, title, body, meta, kind, tags, nid))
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

    def _import_one(
        self,
        e: _Entry,
        result: ImportResult,
        by_id: dict[str, Note],
        taken: set[str],
        same: set[tuple[str, str]],
    ) -> None:
        current = by_id.get(e.note_id) if e.note_id else None
        if current is not None:  # the same note (ppos_id): bring it up to date, keep its history
            if current.locked:
                result.errors.append(f"{e.path}: the note is locked, not updated")
                return
            if (current.title, obsidian_body(current.body).strip()) == (
                e.title,
                obsidian_body(e.body).strip(),
            ):
                result.skipped.append(e.title)
                return
            changes: dict[str, object] = {"title": e.title, "body": e.body, "kind": e.kind}
            if e.tags:
                changes["tags"] = sorted({*current.tags, *e.tags})
            self._notes.update(current.id, changes, force_snapshot=True)
            by_id[current.id] = self._notes.get(current.id)
            result.updated.append(e.title)
            return
        body_key = obsidian_body(e.body).strip()
        if (_DUP_SUFFIX.sub("", title_key(e.title)), body_key) in same:
            result.skipped.append(e.title)
            return
        note_date = None
        if e.kind == NoteKind.JOURNAL and e.meta.get("date"):
            try:
                note_date = date.fromisoformat(str(e.meta["date"]))
            except ValueError:
                note_date = None
        title, n = e.title, 2
        while title_key(title) in taken:  # [[links]] resolve by title: keep every title unique
            title, n = f"{e.title} ({n})", n + 1
        fields: dict[str, object] = {"kind": e.kind, "tags": e.tags}
        if note_date and self._notes.journal_for(note_date) is None:
            fields["note_date"] = note_date
        elif e.kind == NoteKind.JOURNAL:
            fields["kind"] = NoteKind.GENERAL  # one journal per day: keep it as a note
        created = self._notes.create(title=title, body=e.body, **fields)
        by_id[created.id] = created
        taken.add(title_key(title))
        same.add((_DUP_SUFFIX.sub("", title_key(title)), body_key))
        result.created.append(title)
        if title != e.title:
            result.renamed.append(f"{e.title} → {title}")
