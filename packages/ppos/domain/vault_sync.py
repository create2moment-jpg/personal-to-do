"""Rules of the vault's Git sync: which passphrase is good enough, what the states mean, and how two
copies of the vault that both changed become one (docs/specs/vault.md, sections 7 and 15).

Pure: no Git, no files, no encryption.
"""

from __future__ import annotations

import hashlib
import math
import re
from collections import Counter
from dataclasses import dataclass, replace
from datetime import datetime
from typing import TypeVar

from ppos.domain import secrets_vault as v
from ppos.domain.wordlist import WORDS
from ppos.shared.errors import PposError, ValidationError

MIN_SENT_WORK = v.GOOD_WORK  # a cheaper file waits for the next save
MIN_WORDS = 6

WARNINGS = (
    "The other place keeps every version for ever, also what you delete later. Treat the encrypted "
    "file as if strangers could read it: only its passphrase protects it.",
    "Changing the passphrase later does not protect what is already there: old versions still open "
    "with the old passphrase. If a passphrase was exposed, change the passwords inside the vault.",
    "The times of the commits show when each save was made.",
    "The private repository must be used for nothing else.",
)
PUBLIC = (
    "Anybody can read this repository without signing in. The vault is encrypted, but make the "
    "repository private before you go on."
)

# Why nothing was sent or taken in. ``wait``: it goes on by itself or after the step named here.
WAITING = {
    "unlock": "The other place has changes. Unlock the vault and they are brought together.",
    "passphrase": "The copy in the other place has another passphrase. Enter that one to bring "
    "both together.",
    "weak_passphrase": "This passphrase is not strong enough for a copy outside this computer. "
    "Change it to the generated words; then it is sent.",
    "not_checked": "Unlock the vault once: its passphrase is checked before anything is sent.",
    "weak_file": "The last save was made in a busy moment and is protected less than usual. "
    "It is sent after the next save.",
    "offline": "The other place cannot be reached. Everything is saved here; it is tried again.",
    "timeout": "The other place took too long to answer. Everything is saved here; it is tried "
    "again.",
    "busy": "Something else is saving or sending at the same moment. It is tried again.",
}
PROBLEMS = {
    "no_access": "The other place refused the login. Check your SSH key or the saved login of Git, "
    "and that you may write there.",
    "host_key": "This computer does not know the other server yet. Connect to it once in a "
    "terminal with ssh and confirm its fingerprint, then try again.",
    "not_found": "There is no repository at that address, or this login may not see it.",
    "refused": "The other place did not accept the new version (a protected branch, a rule or a "
    "full disk there).",
    "other_content": "That repository holds something else than the vault, so nothing was read or "
    "sent. Use an empty private repository.",
    "other_vault": "That repository holds another vault. Nothing was changed on either side.",
    "damaged": "The file in the other place is not a vault file, or it is damaged. It was not "
    "used.",
    "costly": "The file in the other place needs much more memory than any vault on this computer. "
    "Open it only if it comes from a faster computer of yours.",
    "unreadable": "The copy in the other place could not be opened now. It may be damaged, or "
    "written by a newer version of this app. It was not used.",
    "too_big": "The other place sent far more than copies of a vault need, so it was stopped. "
    "Nothing of it was kept.",
    "too_large": "Both copies together are larger than a vault may be. Nothing was changed.",
    "no_file": "The vault file is missing on this computer. Open a previous version first.",
    "set_up": "The set-up of the sync on this computer was changed or is damaged. Disconnect and "
    "set it up again; nothing is deleted.",
    "no_git": "The program git is not installed on this computer.",
    "failed": "Git could not finish. Everything is saved here; try again.",
}
REASONS = {**WAITING, **PROBLEMS}
# Something the owner should know, although it went well.
_WAY_BACK = (
    "The way back in was turned off or set up anew on another computer, so do not rely on the "
    "recovery code of this computer any more. To have one here, set it up again on this computer."
)
_ASIDE = (
    f"{_WAY_BACK} Its file was not deleted: it is in the folder vault/versions of your data "
    "folder, and its name begins with way-back. With the old code and the answers it still gives "
    "the passphrase it was made for, so choose a new passphrase if somebody else may know them. "
    "If you did not turn it off yourself, check who can write to the repository."
)
_OLDER = (
    "One of the two copies did not go on from the last one both places had: an older "
    "version was opened or restored, or somebody put an older copy into the repository. Both were "
    "brought together and nothing was taken away. Look through the entries: one you deleted may be "
    "back. If you did not do this yourself, check who can write to the repository."
)
NOTICES = {
    "older_copy": _OLDER,
    "way_back": _WAY_BACK,
    "older_copy_way_back": f"{_OLDER} {_WAY_BACK}",
    "way_back_aside": _ASIDE,
    "older_copy_way_back_aside": f"{_OLDER} {_ASIDE}",
}


def add_notice(unseen: str | None, *, older: bool, way_back: str) -> str | None:
    """The notice when something new happened before the last one was seen: nothing gets lost.
    ``way_back``: "", "way_back" or "way_back_aside"."""
    before = unseen or ""
    older = older or before.startswith("older_copy")
    way_back = way_back or before.removeprefix("older_copy").removeprefix("_")
    return "_".join(x for x in ("older_copy" if older else "", way_back) if x) or None


def without_way_back(notice: str | None) -> str | None:
    """The way back in was set up anew: what the notice says about the one before is settled."""
    return "older_copy" if (notice or "").startswith("older_copy") else None


RETRIED = frozenset({"offline", "timeout", "busy", "failed"})  # by itself, a while later


class VaultSyncError(PposError):
    """Always one of the texts above: never what git said, because that can name the address."""

    def __init__(self, reason: str) -> None:
        super().__init__(REASONS[reason])
        self.reason = reason


class VaultSyncAddressError(ValidationError):
    """The address cannot be used. Never repeats it."""


# ------------------------------------------------------------------- passphrase
STRONG, OWN, WEAK = "strong", "own", "weak"
MIN_BITS = 95.0  # of a random password; six words (77 bits) come from a known list and count so
MIN_OWN = 30  # characters

_WORDS = frozenset(WORDS)
_LONGER_WORDS = frozenset(w for w in WORDS if len(w) >= 4)
_LONGEST = max(map(len, WORDS))
_SPLIT = re.compile(r"[-\s._]+")
_RUNS = re.compile("[a-z]+")
_KINDS = re.compile("[A-Za-z]+|[0-9]+|[^A-Za-z0-9]+")
_POOLS = (("[a-z]", 26), ("[A-Z]", 26), ("[0-9]", 10), ("[^A-Za-z0-9]", 28))


def _likely_pairs() -> dict[str, float]:
    """For each pair of letters: how much more often (log2) it is in words than by chance."""
    count = Counter(w[i : i + 2] for w in WORDS for i in range(len(w) - 1))
    total, letters = count.total() + 3 * 26**2, "abcdefghijklmnopqrstuvwxyz"
    return {a + b: math.log2((count[a + b] + 3) / total * 26**2) for a in letters for b in letters}


_LIKELY = _likely_pairs()

STRONGER = (
    "a copy outside this computer can be guessed at for years, so it needs the generated words "
    f"(at least {MIN_WORDS}), a random password of about 20 characters, or your own passphrase of "
    f"at least {MIN_OWN} characters"
)
OWN_WARNING = (
    "You made up this passphrase yourself. Git keeps every version for ever, so somebody can try "
    "for years, and famous lines, songs and sayings are tried first. The generated words are "
    "safer. Go on only if nobody else ever wrote this sentence."
)


class OwnPassphraseError(ValidationError):
    """Long enough, but made up by a person: it needs a separate yes."""

    def __init__(self) -> None:
        super().__init__(OWN_WARNING)


def grade(passphrase: bytes) -> str:
    """For a copy outside this computer (stricter than section 4). ``strong``: it has a form this
    app generates, with enough bits. ``own``: long, but only its owner knows where it is from.
    A floor, not a measure: nobody can tell a quotation from an invention."""
    text = passphrase.decode("utf-8", "replace")
    parts = [p for p in _SPLIT.split(text.casefold()) if p]
    if parts and all(p in _WORDS for p in parts):
        enough = len(parts) >= MIN_WORDS and len(set(parts)) >= MIN_WORDS - 1
        return STRONG if enough else WEAK
    left = v.not_easy(text)
    if _looks_random(text, left):
        return STRONG
    return OWN if len(text) >= MIN_OWN and len(set(text)) >= 14 and left >= 20 else WEAK


def _looks_random(text: str, left: int) -> bool:
    """Bits as for a random draw from the kinds of characters it has, and nothing in it that looks
    like language, a row of keys or a date."""
    pool = sum(size for kind, size in _POOLS if re.search(kind, text))
    if not text.isascii() or " " in text or len(text) * math.log2(max(pool, 2)) < MIN_BITS:
        return False
    plain = sum(ch.isalnum() for ch in text)  # symbols are not counted in ``left``
    if len(set(text)) < 8 or left < 0.7 * plain:
        return False
    runs = _RUNS.findall(text.casefold())
    if 2 * sum(map(_in_words, runs)) >= max(8, sum(map(len, runs))):
        return False
    like_words = sum(_LIKELY[run[i : i + 2]] for run in runs for i in range(len(run) - 1))
    parts = len(_KINDS.findall(text))  # "Letters2024!" has three, a random password many
    return like_words <= (0 if parts <= 3 else 8)


def _in_words(run: str) -> int:
    """How many letters of it belong to words, taking the longest word at each place."""
    i = found = 0
    while i < len(run):
        size = next(
            (
                n
                for n in range(min(_LONGEST, len(run) - i), 3, -1)
                if run[i : i + n] in _LONGER_WORDS
            ),
            0,
        )
        found += size
        i += size or 1
    return found


def check_for_sync(passphrase: bytes, *, own_ok: bool = False) -> None:
    found = grade(passphrase)
    if found == WEAK:
        raise ValidationError(f"this passphrase is not strong enough for the sync: {STRONGER}")
    if found == OWN and not own_ok:
        raise OwnPassphraseError


# ------------------------------------------------------------------ two copies in one
@dataclass(frozen=True)
class Merged:
    doc: v.VaultDoc
    both_changed: tuple[str, ...]  # ids of entries where a value changed twice: both are kept


_T = TypeVar("_T")
_LABEL = {
    "title": "Title", "username": "User name", "secret": "Password or key", "url": "Web address",
    "notes": "Notes",
}  # fmt: skip


def merge(
    ours: v.VaultDoc, theirs: v.VaultDoc, base: v.VaultDoc | None, save_id: str, now: datetime
) -> Merged:
    """One vault from two that were changed apart, entry by entry. ``base``: the last state both
    had, when it is known. Nothing is lost: of a value that changed on both sides the newer one is
    shown and the other one stays in the entry, as a field of its own and in the history. The same
    two copies give the same entries on every computer."""
    if ours.vault_id != theirs.vault_id:
        raise VaultSyncError("other_vault")
    if base is not None and base.vault_id != ours.vault_id:
        base = None
    before = {e.id: e for e in base.entries} if base else {}
    mine, other = {e.id: e for e in ours.entries}, {e.id: e for e in theirs.entries}
    entries: list[v.Entry] = []
    twice: list[str] = []
    for entry_id in dict.fromkeys([*mine, *other]):
        o, t, b = mine.get(entry_id), other.get(entry_id), before.get(entry_id)
        if o is None or t is None:
            left = o or t
            assert left is not None
            if left != b:  # else: deleted for good on the other side, and not touched here
                entries.append(left)
            continue
        entry, conflict = _merge_entry(o, t, b)
        entries.append(entry)
        if conflict:
            twice.append(entry_id)
    idle = _three(ours.idle_minutes, theirs.idle_minutes, base.idle_minutes if base else None)
    doc = v.VaultDoc(
        ours.vault_id,
        max(ours.revision, theirs.revision) + 1,
        _join_saves(ours.saves, theirs.saves, save_id),
        min(ours.created_at, theirs.created_at),
        now,
        min(ours.idle_minutes, theirs.idle_minutes) if idle is None else idle,
        tuple(entries),
    )
    return Merged(doc, tuple(twice))


def _join_saves(ours: tuple[str, ...], theirs: tuple[str, ...], new: str) -> tuple[str, ...]:
    """The result follows both: the last save of each must stay in the list."""
    room = v.MAX_SAVES // 3
    known = set(theirs)
    shared = [s for s in ours if s in known]
    only_ours = [s for s in ours if s not in known][-room:]
    only_theirs = [s for s in theirs if s not in set(shared)][-room:]
    kept = {ours[-1], theirs[-1]}
    early = [s for s in shared if s not in kept]
    late = [s for s in shared if s in kept]
    tail = [*late, *only_theirs, *only_ours, new]
    return (*early[-(v.MAX_SAVES - len(tail)) :], *tail)


def _three(ours: _T, theirs: _T, base: _T | None) -> _T | None:
    """The value after both changes, or None when both changed it differently."""
    if ours == theirs or theirs == base:
        return ours
    return theirs if ours == base else None


def _states(e: v.Entry) -> list[v.Content]:
    return [*(h.content for h in e.history), e.content]


def _merge_entry(o: v.Entry, t: v.Entry, b: v.Entry | None) -> tuple[v.Entry, bool]:
    if o == t or t == b:
        return o, False
    if o == b:
        return t, False
    if b is not None:
        before: v.Content | None = b.content
    else:  # the newest text both have had
        seen = _states(o)
        before = next((c for c in reversed(_states(t)) if c in seen), None)
    # The newer edit wins; with equal times the comparison only has to be the same everywhere.
    new, old = sorted((o, t), key=_age, reverse=True)
    content, conflict = _merge_content(new.content, old.content, before)
    updated = max(o.updated_at, t.updated_at)
    history = _join_history(o, t, content, updated)
    last = max(o.revision, t.revision, *(h.revision for h in history), 0)
    entry = v.Entry(
        id=o.id,
        kind=new.kind,
        revision=last + 1,
        created_at=min(o.created_at, t.created_at),
        updated_at=updated,
        content=content,
        history=history,
        deleted_at=_deleted(o, t, b, before),
    )
    return entry, conflict


def _age(e: v.Entry) -> tuple[datetime, int, str]:
    return e.updated_at, e.revision, _fingerprint(e.content)


def _fingerprint(content: v.Content) -> str:
    """Only to put two texts in a fixed order."""
    parts = [content.title, content.username, content.secret, content.url, content.notes]
    parts += [x for f in content.fields for x in (f.id, f.name, f.value, str(f.hidden))]
    return hashlib.sha256("\0".join(parts).encode("utf-8", "surrogatepass")).hexdigest()


def _deleted(
    o: v.Entry, t: v.Entry, b: v.Entry | None, before: v.Content | None
) -> datetime | None:
    if o.deleted_at and t.deleted_at:
        return max(o.deleted_at, t.deleted_at)
    if not o.deleted_at and not t.deleted_at:
        return None
    if b is None:  # which side is the newer one is not known: nothing is taken away
        return None
    gone, here = (o, t) if o.deleted_at else (t, o)
    if b.deleted_at:  # restored on one side: that was the change
        return None
    # Edited on one side, deleted on the other: the edit stays visible.
    return gone.deleted_at if here.content == before else None


def _merge_content(
    new: v.Content, old: v.Content, before: v.Content | None
) -> tuple[v.Content, bool]:
    values: dict[str, str] = {}
    extra: list[v.CustomField] = []
    for name, label in _LABEL.items():
        mine, other = getattr(new, name), getattr(old, name)
        value = _three(mine, other, getattr(before, name) if before else None)
        if value is None:  # changed on both sides
            value, loser = (mine, other) if mine.strip() else (other, mine)
            if loser.strip():
                extra.append(_kept(label, loser, hidden=name in ("secret", "notes")))
        values[name] = value
    fields = _merge_fields(new.fields, old.fields, before.fields if before else (), extra)
    known = {f.id for f in fields}
    fields += [f for f in dict.fromkeys(extra) if f.id not in known]
    conflict = bool(extra)
    if len(fields) > v.MAX_FIELDS:  # the history has them as well: the entry must stay editable
        ids = {f.id for f in extra}
        fields = [f for f in fields if f.id not in ids]
    return v.Content(**values, fields=tuple(fields)), conflict


def _kept(label: str, value: str, *, hidden: bool) -> v.CustomField:
    """The same id on every computer, so that merging again adds nothing."""
    name = f"{label[: v.MAX_NAME - 40]} (other computer)"
    digest = hashlib.sha256(f"{name}\0{value}".encode("utf-8", "surrogatepass")).hexdigest()
    return v.CustomField(f"kept-{digest[:24]}", name, value, hidden)


def _merge_fields(
    new: tuple[v.CustomField, ...],
    old: tuple[v.CustomField, ...],
    before: tuple[v.CustomField, ...],
    extra: list[v.CustomField],
) -> list[v.CustomField]:
    n, o, b = ({f.id: f for f in fields} for fields in (new, old, before))
    out: list[v.CustomField] = []
    for field_id in dict.fromkeys([*n, *o]):
        mine, other, was = n.get(field_id), o.get(field_id), b.get(field_id)
        if mine is None or other is None:
            left = mine or other
            assert left is not None
            if left != was:  # else: removed on the other side
                out.append(left)
            continue
        found = _three(mine, other, was)
        if found is None:
            value = _three(mine.value, other.value, was.value if was else None)
            name = _three(mine.name, other.name, was.name if was else None)
            if value is None:
                value = mine.value
                extra.append(_kept(mine.name, other.value, hidden=mine.hidden or other.hidden))
            found = v.CustomField(
                field_id, mine.name if name is None else name, value, mine.hidden or other.hidden
            )
        out.append(found)
    return out


def _join_history(
    o: v.Entry, t: v.Entry, content: v.Content, updated: datetime
) -> tuple[v.OldContent, ...]:
    """Every text either side ever had. What both share keeps its number, the rest is numbered on
    in the order of time (a number names one old text)."""
    in_theirs = set(t.history)
    shared = [h for h in o.history if h in in_theirs]
    rest = {
        (h.replaced_at, h.revision, _fingerprint(h.content)): h
        for h in (*o.history, *t.history)
        if h not in shared
    }
    for e in (o, t):
        if e.content != content:
            rest[(updated, e.revision, _fingerprint(e.content))] = v.OldContent(
                e.revision, updated, e.content
            )
    number = max((h.revision for h in shared), default=0)
    out = list(shared)
    for i, key in enumerate(sorted(rest), number + 1):
        out.append(replace(rest[key], revision=i))
    return tuple(out)
