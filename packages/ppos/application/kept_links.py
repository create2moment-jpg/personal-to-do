"""The earlier names links still have, when they could not follow a rename.

A later rename takes them along, but only where they meant the same item when the rename went
wrong. Per name the sources that held it then are kept; a source is dropped once it is saved
without the link, and the name is dropped once another item is given it. In doubt a link is left
alone: one that stays old can be corrected by hand, a wrong one is not noticed.

``name``: as written in ``[[...]]`` (a board's is ``board:Name``). ``item``: its note or board id.

One rule for the row, which is not encrypted (``_clean``): NOTHING of a locked note or board is
in it, not its id and not a name it had. So a locked one keeps no earlier name, and its old links
are corrected by hand. A drawing's own note stands as ``DRAWN`` while locked: the drawing says
openly which note that is. The doubt is ids of open notes alone, without names.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping

from ppos.application.ports import UnitOfWork
from ppos.domain.notes import EntityType
from ppos.domain.wikilinks import title_key

DRAWN = "drawn"  # as a source of a board's name: the note that board is drawn in, not named


def _ids(value: object) -> bool:
    return isinstance(value, list) and all(isinstance(i, str) for i in value)


def _read(data: object) -> tuple[dict[str, dict[str, list[str]]], set[str]] | None:
    """What the row says; None for any other shape. It is a comfort for links: a damaged one is
    dropped, it must never keep a note from being saved."""
    if not isinstance(data, dict):
        return None
    of, doubt = data.get("of", {}), data.get("doubt", [])
    if not isinstance(of, dict) or not _ids(doubt):
        return None
    if not all(isinstance(n, dict) and all(_ids(i) for i in n.values()) for n in of.values()):
        return None
    return of, set(doubt)


class KeptLinks:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow
        # item -> name -> the sources whose link meant the item
        self._of: dict[str, dict[str, list[str]]]
        # sources with a link that meant another item than the one holding its name after it:
        # they are taken along by no later holder
        self._doubt: set[str]
        read = _read(uow.settings.kept_links())
        self._of, self._doubt = read or ({}, set())
        self._changed = read is None

    def of(self, item: str) -> dict[str, set[str]]:
        return {name: set(ids) for name, ids in self._of.get(item, {}).items()}

    def doubtful(self) -> set[str]:
        return set(self._doubt)

    def keep(self, item: str, names: Mapping[str, Iterable[str]]) -> None:
        """What ``item`` keeps from now on (a name nothing holds is not kept)."""
        held = {name: sorted(ids) for name, ids in names.items() if ids}
        if held != self._of.get(item, {}):
            self._of.pop(item, None)
            if held:
                self._of[item] = held
            self._changed = True

    def taken(self, name: str, item: str) -> None:
        """``item`` is now called ``name``: nobody else's links with it follow any more."""
        key = title_key(name)
        for other in [i for i in self._of if i != item]:
            names = self.of(other)
            for old in [n for n in names if title_key(n) == key]:
                self._doubt |= names.pop(old) - {DRAWN}
                self._changed = True
            self.keep(other, names)

    def saved(self, source: str, keys: Collection[str], present: bool = False) -> None:
        """This note was saved: ``keys`` are link targets it lost (``present``: the ones it has,
        every other is lost)."""
        for item in list(self._of):
            names = self.of(item)
            for name, ids in names.items():
                if (title_key(name) in keys) is not present:
                    ids.discard(source)
            self.keep(item, names)

    def unlocked(self, note: str, keys: Collection[str], drawings: Collection[str]) -> None:
        """A note was opened again: ``keys`` are what it links to now. In its ``drawings`` it is a
        source like any other again."""
        for item in [i for i in self._of if i in drawings]:
            names = self.of(item)
            for name, ids in names.items():
                if DRAWN in ids:
                    ids.discard(DRAWN)
                    if title_key(name) in keys:
                        ids.add(note)
            self.keep(item, names)
        self.saved(note, keys, present=True)

    def gone(self, ids: Collection[str]) -> None:
        """Deleted for good."""
        for item in list(self._of):
            names = {} if item in ids else self.of(item)
            self.keep(item, {n: held - set(ids) for n, held in names.items()})
        if self._doubt & set(ids):
            self._doubt -= set(ids)
            self._changed = True

    def _clean(self) -> None:
        """The rule of the row: nothing of a locked note or board."""
        if not self._of and not self._doubt:
            return
        shut = set(self._uow.notes.locked_ids())
        if self._of:
            shut |= {b.id for b, _ in self._uow.boards.all() if b.locked}
        for item in list(self._of):
            names = {} if item in shut else self.of(item)
            for ids in names.values():
                for note in ids & shut:
                    ids.discard(note)
                    if any(
                        k.target_type is EntityType.BOARD and k.target_id == item
                        for k in self._uow.links.for_entity(EntityType.NOTE, note)
                    ):
                        ids.add(DRAWN)
            self.keep(item, names)
        if self._doubt & shut:
            self._doubt -= shut
            self._changed = True

    def save(self, *, locked: bool = False) -> None:
        """Write the row, clean. ``locked``: something has just been locked."""
        if self._changed or locked:
            self._clean()
        if self._changed:
            self._uow.settings.set_kept_links({"of": self._of, "doubt": sorted(self._doubt)})
            self._changed = False


def name_taken(uow: UnitOfWork, name: str, item: str) -> None:
    """``item`` has this name now (made, restored): nobody else's links with it follow theirs."""
    kept = KeptLinks(uow)
    kept.taken(name, item)
    kept.save()


def something_locked(uow: UnitOfWork) -> None:
    KeptLinks(uow).save(locked=True)


def purged(uow: UnitOfWork, ids: Collection[str]) -> None:
    kept = KeptLinks(uow)
    kept.gone(ids)
    kept.save()
