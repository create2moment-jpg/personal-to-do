"""Vault for passwords and keys: entries, their history and the document format.

Pure rules, no encryption and no files (see docs/specs/vault.md). Everything is immutable: a change
makes a new document, so a failed save leaves the old one untouched. Secret values are left out of
every ``repr`` and no error message repeats what was typed.
"""

from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Callable
from dataclasses import asdict, dataclass, field, replace
from datetime import datetime
from enum import Enum
from typing import Any, TypeVar

from ppos.shared.errors import (
    ConflictError,
    LockedError,
    NotFoundError,
    PposError,
    TooManyAttemptsError,
    ValidationError,
)

FORMAT = "ppos-vault"
VERSION = 1
WITH_RECOVERY = 2  # an app that does not know the way back in must not drop it
PAD_TO = 4096  # the size of the file says little about its content
MAX_SAVES = 200  # ids of past saves kept, to recognise a successor of what we have open

MAX_NAME = 1_000
MAX_VALUE = 64 * 1024
MAX_FIELDS = 100
MAX_PAYLOAD = 16 * 1024 * 1024

MIN_PASSPHRASE = 16
MIN_DISTINCT = 8
MAX_PASSPHRASE = 1024

MAX_WORK = 22  # never opened above this (4 GB): a crafted file could stop the computer
GOOD_WORK = 18  # log2 of the scrypt cost: age's own default, 256 MB for every guess

IDLE_CHOICES = (1, 5, 10, 15, 30, 60)  # minutes
DEFAULT_IDLE = 5


WAY_OUT = (
    "If its passphrase was changed and only the old one is known: run `ppos vault set-aside` on "
    "this computer. It moves the current file to the previous versions (nothing is deleted); then "
    "an older version opens with the old passphrase"
)


class WrongPassphraseError(ValidationError):
    """The passphrase does not open the file."""


class VaultFileError(PposError):
    """The vault file is damaged, missing, from a newer version, or cannot be written."""


class VaultCostlyError(VaultFileError):
    """Opening needs much more memory than any vault did on this computer. That may be right (it was
    made on a faster one), so the person may say "open anyway"."""

    def __init__(self, work: int) -> None:
        self.needs_mb = 2 ** (work - 10)  # scrypt with r=8: 1 KiB for each step
        super().__init__(
            f"opening this file needs about {self.needs_mb} MB of memory, much more than any vault "
            "used on this computer: open it anyway only if it comes from a faster computer of yours"
        )


class VaultNeedsCurrentError(LockedError):
    """A previous version was asked for while the current file is fine and locked."""

    def __init__(self) -> None:
        super().__init__(f"unlock the current vault first, then open a previous version. {WAY_OUT}")


class VaultConflictError(ConflictError):
    """The entry was changed since the caller read it: nothing was written."""

    def __init__(self, entry_id: str, revision: int) -> None:
        super().__init__("this entry was changed in another window")
        self.entry_id = entry_id
        self.revision = revision  # the current one


class VaultWaitError(TooManyAttemptsError):
    """Too many wrong passphrases."""

    def __init__(self, seconds: int) -> None:
        super().__init__(f"too many wrong attempts: try again in {seconds} s")
        self.seconds = seconds


class VaultBusyError(TooManyAttemptsError):
    """Another slow call (an unlock or a save) is running: the same call works in a moment."""

    def __init__(self) -> None:
        super().__init__("the vault is busy: try again in a moment")


class VaultNotFoundError(NotFoundError):
    """Says what is missing, never what was asked for."""

    def __init__(self, what: str) -> None:
        super().__init__(what, "")
        self.args = (f"this {what} does not exist (any more)",)


class EntryKind(str, Enum):
    LOGIN = "login"
    KEY = "key"  # API key, token, SSH key
    NOTE = "note"


@dataclass(frozen=True)
class CustomField:
    id: str
    name: str = field(repr=False)
    value: str = field(repr=False)
    hidden: bool = True


@dataclass(frozen=True)
class Content:
    """What the person typed. ``secret`` is the password or key; a note's text is ``notes``."""

    title: str = field(default="", repr=False)
    username: str = field(default="", repr=False)
    secret: str = field(default="", repr=False)
    url: str = field(default="", repr=False)
    notes: str = field(default="", repr=False)
    fields: tuple[CustomField, ...] = ()


@dataclass(frozen=True)
class FieldChange:
    """One custom field after the edit. ``value`` None: keep the value it has (never shown)."""

    id: str
    name: str = field(repr=False)
    value: str | None = field(default=None, repr=False)
    hidden: bool = True


@dataclass(frozen=True)
class Changes:
    """An edit. None means "keep": a window need not know a hidden value to edit the rest."""

    title: str | None = field(default=None, repr=False)
    username: str | None = field(default=None, repr=False)
    secret: str | None = field(default=None, repr=False)
    url: str | None = field(default=None, repr=False)
    notes: str | None = field(default=None, repr=False)
    fields: tuple[FieldChange, ...] | None = None  # the full list: one left out is removed


@dataclass(frozen=True)
class OldContent:
    revision: int
    replaced_at: datetime
    content: Content


@dataclass(frozen=True)
class Entry:
    id: str
    kind: EntryKind
    revision: int
    created_at: datetime
    updated_at: datetime
    content: Content
    history: tuple[OldContent, ...] = ()
    deleted_at: datetime | None = None


@dataclass(frozen=True)
class EntrySummary:
    """A row of the list: nothing secret in it."""

    id: str
    kind: EntryKind
    revision: int
    created_at: datetime
    updated_at: datetime
    deleted_at: datetime | None
    title: str = field(repr=False)
    username: str = field(repr=False)
    url: str = field(repr=False)
    has_secret: bool
    has_notes: bool


@dataclass(frozen=True)
class FieldInfo:
    """A custom field without its value when that is hidden."""

    id: str
    name: str = field(repr=False)
    hidden: bool
    value: str | None = field(repr=False)


@dataclass(frozen=True)
class OldInfo:
    """An older revision: what was replaced (as ``reveal`` names it, with a label), no value."""

    revision: int
    replaced_at: datetime
    replaced: tuple[tuple[str, str], ...] = field(repr=False)


@dataclass(frozen=True)
class EntryDetail:
    summary: EntrySummary
    fields: tuple[FieldInfo, ...]
    old: tuple[OldInfo, ...]  # oldest first


@dataclass(frozen=True)
class RecoveryNote:
    """The part of the way back in that only the open vault knows (``domain/vault_recovery.py``)."""

    id: str
    email: str = field(repr=False)
    public: str = field(repr=False)  # locks the passphrase at every change; taken from here only
    check: str = field(repr=False)  # of the recovery file that belongs to it
    sealed: str  # which locked passphrase in that file is the current one


@dataclass(frozen=True)
class VaultDoc:
    vault_id: str
    revision: int
    saves: tuple[str, ...]
    created_at: datetime
    changed_at: datetime
    idle_minutes: int = DEFAULT_IDLE
    entries: tuple[Entry, ...] = ()
    recovery: RecoveryNote | None = None

    @property
    def last_save(self) -> str:
        return self.saves[-1]

    def follows(self, other: VaultDoc) -> bool:
        """Was this document made from ``other`` (so nothing of ``other`` is missing in it)?"""
        return self.vault_id == other.vault_id and other.last_save in self.saves


# ------------------------------------------------------------------- passphrase
def normalise_passphrase(text: str) -> bytes:
    """The bytes given to age. NFC: the same letters from another keyboard are the same."""
    try:
        return unicodedata.normalize("NFC", text).encode()
    except UnicodeEncodeError:
        pass  # raised below, outside the handler: the original error carries the text
    raise ValidationError("the passphrase contains characters that cannot be used")


def check_passphrase(text: str) -> bytes:
    """Rules for a NEW passphrase (an existing one is only tried). Returns its bytes."""
    raw = normalise_passphrase(text)
    text = raw.decode()
    if len(text) < MIN_PASSPHRASE:
        raise ValidationError(f"use a passphrase of at least {MIN_PASSPHRASE} characters")
    if len(text) > MAX_PASSPHRASE:
        raise ValidationError("that passphrase is too long")
    if len(set(text)) < MIN_DISTINCT:
        raise ValidationError(f"use at least {MIN_DISTINCT} different characters")
    if text != text.strip():
        raise ValidationError("remove the space at the start or end of the passphrase")
    if any(unicodedata.category(ch) in ("Cc", "Zl", "Zp") for ch in text):
        raise ValidationError("the passphrase cannot contain line breaks or control characters")
    if _too_easy(text):
        raise ValidationError(
            "that passphrase is easy to guess (repeats, rows of keys, years or a well-known "
            "phrase): use the random words, or something longer that nobody else would write"
        )
    return raw


_ROWS: tuple[str, ...] = (
    "abcdefghijklmnopqrstuvwxyz",
    "01234567890",
    "qwertyuiop",
    "asdfghjkl",
    "zxcvbnm",
)
_ROWS += ("qwertzuiop", "yxcvbnm", "azertyuiop", "qsdfghjklm", "wxcvbn")
_KNOWN = re.compile(
    "correcthorsebatterystaple|passphrase|password|passwort|passw0rd|letmein|welcome|iloveyou"
    "|admin|master|secret|login|(?:19|20)[0-9][0-9]"
)
_MIN_LEFT = 8  # characters that must remain once everything easy is taken out


def _too_easy(text: str) -> bool:
    """A small list of what people type first. Not a measure of strength."""
    return not_easy(text) < _MIN_LEFT


def not_easy(text: str) -> int:
    """How many characters remain once repeats, rows of keys, years and the like are taken out."""
    size = len(text)
    if any(all(text[i] == text[i - n] for i in range(n, size)) for n in range(1, size // 2 + 1)):
        return 0  # the same piece again and again
    left = "".join(ch for ch in text.casefold() if ch.isalnum())
    left = _KNOWN.sub("", left)
    for row in _ROWS:
        for keys in (row, row[::-1]):
            for n in range(len(keys), 3, -1):
                for i in range(len(keys) - n + 1):
                    left = left.replace(keys[i : i + n], "")
    return len(re.sub(r"(.)\1{2,}", r"\1", left))


# ---------------------------------------------------------------------- entries
_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")


def _check_text(name: str, value: str, limit: int) -> None:
    if len(value) > limit:
        raise ValidationError(f"{name} is too long (at most {limit:,} characters)")
    if any("\ud800" <= ch <= "\udfff" for ch in value):
        raise ValidationError(f"{name} contains broken characters")


def check_content(content: Content) -> None:
    if not content.title.strip():
        raise ValidationError("give the entry a title")
    _check_text("title", content.title, MAX_NAME)
    _check_text("user name", content.username, MAX_NAME)
    _check_text("password or key", content.secret, MAX_VALUE)
    _check_text("web address", content.url, MAX_VALUE)
    _check_text("notes", content.notes, MAX_VALUE)
    if len(content.fields) > MAX_FIELDS:
        raise ValidationError(f"at most {MAX_FIELDS} custom fields")
    if len({f.id for f in content.fields}) != len(content.fields):
        raise ValidationError("two custom fields have the same id")
    for f in content.fields:
        if not _ID.fullmatch(f.id):
            raise ValidationError("a custom field has no valid id")
        if not f.name.strip():
            raise ValidationError("give the custom field a name")
        _check_text("field name", f.name, MAX_NAME)
        _check_text("field value", f.value, MAX_VALUE)


def apply_changes(content: Content, changes: Changes) -> Content:
    typed = {
        name: value
        for name in ("title", "username", "secret", "url", "notes")
        if (value := getattr(changes, name)) is not None
    }
    fields = content.fields
    if changes.fields is not None:
        known = {f.id: f.value for f in content.fields}
        new = []
        for f in changes.fields:
            value = known.get(f.id) if f.value is None else f.value
            if value is None:
                raise ValidationError("a new custom field needs a value")
            new.append(CustomField(f.id, f.name, value, f.hidden))
        fields = tuple(new)
    out = replace(content, fields=fields, **typed)
    check_content(out)
    return out


def find(doc: VaultDoc, entry_id: str) -> Entry:
    for e in doc.entries:
        if e.id == entry_id:
            return e
    raise VaultNotFoundError("entry")


def _put(doc: VaultDoc, entry: Entry) -> VaultDoc:
    return replace(doc, entries=tuple(entry if e.id == entry.id else e for e in doc.entries))


def _at_revision(doc: VaultDoc, entry_id: str, base_revision: int) -> Entry:
    entry = find(doc, entry_id)
    if entry.revision != base_revision:
        raise VaultConflictError(entry.id, entry.revision)
    return entry


def add_entry(
    doc: VaultDoc, entry_id: str, kind: EntryKind, content: Content, now: datetime
) -> VaultDoc:
    """The caller makes the id, so repeating a create whose answer was lost adds nothing."""
    if not _ID.fullmatch(entry_id):
        raise ValidationError("the entry has no valid id")
    check_content(content)
    for e in doc.entries:
        if e.id == entry_id:
            if e.revision == 1 and e.kind == kind and e.content == content:
                return doc
            raise VaultConflictError(e.id, e.revision)
    return replace(doc, entries=(*doc.entries, Entry(entry_id, kind, 1, now, now, content)))


def update_entry(
    doc: VaultDoc, entry_id: str, base_revision: int, changes: Changes, now: datetime
) -> VaultDoc:
    entry = find(doc, entry_id)
    # Exactly this change on exactly that revision was already saved: the answer got lost.
    if (
        entry.revision == base_revision + 1
        and entry.deleted_at is None
        and entry.history
        and entry.history[-1].revision == base_revision
        and apply_changes(entry.history[-1].content, changes) == entry.content
    ):
        return doc
    entry = _at_revision(doc, entry_id, base_revision)
    if entry.deleted_at is not None:
        raise ConflictError("this entry is in Recently deleted: restore it first")
    content = apply_changes(entry.content, changes)
    if content == entry.content:
        return doc
    old = OldContent(entry.revision, now, entry.content)
    return _put(
        doc,
        replace(
            entry,
            revision=entry.revision + 1,
            updated_at=now,
            content=content,
            history=(*entry.history, old),
        ),
    )


def delete_entry(doc: VaultDoc, entry_id: str, base_revision: int, now: datetime) -> VaultDoc:
    """To "Recently deleted": everything is kept."""
    if find(doc, entry_id).deleted_at is not None:
        return doc
    entry = _at_revision(doc, entry_id, base_revision)
    return _put(doc, replace(entry, revision=entry.revision + 1, updated_at=now, deleted_at=now))


def restore_entry(doc: VaultDoc, entry_id: str, now: datetime) -> VaultDoc:
    entry = find(doc, entry_id)
    if entry.deleted_at is None:
        return doc
    return _put(doc, replace(entry, revision=entry.revision + 1, updated_at=now, deleted_at=None))


def purge_entry(doc: VaultDoc, entry_id: str, base_revision: int) -> VaultDoc:
    """Delete for good, history included. Only what is in "Recently deleted", only when asked."""
    entry = _at_revision(doc, entry_id, base_revision)
    if entry.deleted_at is None:
        raise ConflictError("this entry was restored: delete it first")
    return replace(doc, entries=tuple(e for e in doc.entries if e.id != entry_id))


def set_idle(doc: VaultDoc, minutes: int) -> VaultDoc:
    if minutes not in IDLE_CHOICES:
        raise ValidationError(f"lock after one of {', '.join(map(str, IDLE_CHOICES))} minutes")
    return doc if doc.idle_minutes == minutes else replace(doc, idle_minutes=minutes)


# ------------------------------------------------------------------ what is shown
def summarise(entry: Entry) -> EntrySummary:
    c = entry.content
    return EntrySummary(
        entry.id, entry.kind, entry.revision, entry.created_at, entry.updated_at, entry.deleted_at,
        c.title, c.username, c.url, bool(c.secret), bool(c.notes),
    )  # fmt: skip


def describe(entry: Entry) -> EntryDetail:
    states = [*(h.content for h in entry.history), entry.content]
    return EntryDetail(
        summarise(entry),
        tuple(
            FieldInfo(f.id, f.name, f.hidden, None if f.hidden else f.value)
            for f in entry.content.fields
        ),
        tuple(
            OldInfo(h.revision, h.replaced_at, _replaced(h.content, after))
            for h, after in zip(entry.history, states[1:], strict=True)
        ),
    )


def _replaced(old: Content, new: Content) -> tuple[tuple[str, str], ...]:
    """What the older content had that is different or gone in the one after it."""
    kept = {f.id: f.value for f in new.fields}
    return (
        *(
            (what, "")
            for what in _PLAIN
            if getattr(old, what) and getattr(old, what) != getattr(new, what)
        ),
        *((f"field:{f.id}", f.name) for f in old.fields if f.value and kept.get(f.id) != f.value),
    )


_PLAIN = ("title", "username", "secret", "url", "notes")


def reveal(entry: Entry, what: str, revision: int | None = None) -> str:
    """One value, of now or of an older revision: one of ``_PLAIN`` or ``field:<id>``."""
    content = entry.content
    if revision is not None and revision != entry.revision:
        old = next((h.content for h in entry.history if h.revision == revision), None)
        if old is None:
            raise VaultNotFoundError("older value")
        content = old
    if what in _PLAIN:
        return str(getattr(content, what))
    for f in content.fields:
        if what == f"field:{f.id}":
            return f.value
    raise VaultNotFoundError("value")


# ----------------------------------------------------------------- document format
def new_doc(vault_id: str, save_id: str, now: datetime) -> VaultDoc:
    return VaultDoc(vault_id, 1, (save_id,), now, now)


def next_save(doc: VaultDoc, save_id: str, now: datetime) -> VaultDoc:
    return replace(
        doc,
        revision=doc.revision + 1,
        saves=(*doc.saves, save_id)[-MAX_SAVES:],
        changed_at=now,
    )


def _json_default(value: object) -> str:
    if isinstance(value, datetime):
        return value.isoformat()
    raise TypeError(type(value).__name__)


def dump(doc: VaultDoc) -> bytes:
    version = VERSION if doc.recovery is None else WITH_RECOVERY
    data = {"format": FORMAT, "version": version, **asdict(doc)}
    if doc.recovery is None:
        del data["recovery"]
    raw = json.dumps(data, default=_json_default, ensure_ascii=False, indent=1).encode()
    if len(raw) > MAX_PAYLOAD:
        raise ValidationError(
            f"the vault would be larger than {MAX_PAYLOAD // (1024 * 1024)} MB: nothing was saved"
        )
    return raw + b" " * (-len(raw) % PAD_TO)


_T = TypeVar("_T")
_DAMAGED = "the vault opened, but its content is not in a form this app knows"


def _take(data: Any, spec: dict[str, type | tuple[type, ...]]) -> dict[str, Any]:
    """Exactly these keys with these types. An unknown key is refused, never dropped."""
    if not isinstance(data, dict) or set(data) != set(spec):
        raise ValueError
    for key, kinds in spec.items():
        value = data[key]
        if not isinstance(value, kinds) or (isinstance(value, bool) and kinds is not bool):
            raise ValueError
    return data


def _many(rows: list[Any], read: Callable[[Any], _T]) -> tuple[_T, ...]:
    return tuple(read(row) for row in rows)


def _time(value: str) -> datetime:
    at = datetime.fromisoformat(value)
    if at.tzinfo is None:
        raise ValueError
    return at


def _id(value: str) -> str:
    if not _ID.fullmatch(value):
        raise ValueError
    return value


def _read_field(data: Any) -> CustomField:
    d = _take(data, {"id": str, "name": str, "value": str, "hidden": bool})
    return CustomField(_id(d["id"]), d["name"], d["value"], d["hidden"])


def _read_content(data: Any) -> Content:
    d = _take(
        data,
        {"title": str, "username": str, "secret": str, "url": str, "notes": str, "fields": list},
    )
    return Content(**{**d, "fields": _many(d["fields"], _read_field)})


def _read_old(data: Any) -> OldContent:
    d = _take(data, {"revision": int, "replaced_at": str, "content": dict})
    return OldContent(d["revision"], _time(d["replaced_at"]), _read_content(d["content"]))


def _read_entry(data: Any) -> Entry:
    d = _take(
        data,
        {
            "id": str, "kind": str, "revision": int, "created_at": str, "updated_at": str,
            "content": dict, "history": list, "deleted_at": (str, type(None)),
        },
    )  # fmt: skip
    return Entry(
        id=_id(d["id"]),
        kind=EntryKind(d["kind"]),
        revision=d["revision"],
        created_at=_time(d["created_at"]),
        updated_at=_time(d["updated_at"]),
        content=_read_content(d["content"]),
        history=_many(d["history"], _read_old),
        deleted_at=_time(d["deleted_at"]) if d["deleted_at"] is not None else None,
    )


def _read_recovery(data: Any) -> RecoveryNote:
    names = ("id", "email", "public", "check", "sealed")
    return RecoveryNote(**_take(data, dict.fromkeys(names, str)))


def _read_doc(data: Any) -> VaultDoc:
    recovery = None
    if data["version"] == WITH_RECOVERY:
        data = dict(data)
        recovery = _read_recovery(data.pop("recovery", None))
    d = _take(
        data,
        {
            "format": str, "version": int, "vault_id": str, "revision": int, "saves": list,
            "created_at": str, "changed_at": str, "idle_minutes": int, "entries": list,
        },
    )  # fmt: skip
    if not d["saves"] or not all(isinstance(s, str) for s in d["saves"]):
        raise ValueError
    entries = _many(d["entries"], _read_entry)
    if len({e.id for e in entries}) != len(entries) or d["idle_minutes"] not in IDLE_CHOICES:
        raise ValueError
    return VaultDoc(
        d["vault_id"], d["revision"], tuple(d["saves"]), _time(d["created_at"]),
        _time(d["changed_at"]), d["idle_minutes"], entries, recovery,
    )  # fmt: skip


def load(payload: bytes) -> VaultDoc:
    """Strict: a newer version or an unknown field is refused, so nothing is silently dropped."""
    problem = _DAMAGED
    try:
        data = json.loads(payload)
        if isinstance(data, dict) and data.get("format") == FORMAT:
            version = data.get("version")
            if version in (VERSION, WITH_RECOVERY) and not isinstance(version, bool):
                return _read_doc(data)
            if isinstance(version, int) and version > WITH_RECOVERY:
                problem = "this vault was written by a newer version of the app: update the app"
    except (ValueError, TypeError, RecursionError):
        pass  # raised below, outside the handler: a JSON error carries the whole document
    raise VaultFileError(problem)
