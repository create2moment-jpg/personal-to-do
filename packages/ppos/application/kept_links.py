"""The earlier names links still have, when they could not follow a rename.

A later rename takes them along, but only where they meant the same item when the rename went
wrong. Per name the sources that held it then are kept; a source is dropped once it is saved
without the link, and the name is dropped once another item is given it. In doubt a link is left
alone: one that stays old can be corrected by hand, a wrong one is not noticed.

``name``: as written in ``[[...]]`` (a board's is ``board:Name``). ``item``: its note or board id.

The row is not encrypted, so it says nothing about what is locked: a locked note is no source (a
drawing's own note stands as ``DRAWN``, which the drawing says openly anyway), and a name a locked
item had stays as doubt only while an open one is called it or keeps it.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping
from typing import Any

from ppos.application.ports import UnitOfWork
from ppos.domain.wikilinks import title_key

DRAWN = "drawn"  # as a source of a board's name: the note that board is drawn in, not named


class KeptLinks:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow
        data = uow.settings.kept_links()
        # item -> name -> the sources whose link meant the item
        self._of: dict[str, dict[str, list[str]]] = data.get("of", {})
        # title key -> "in": sources that meant another item than the one holding the name after
        # it; "had": the items that had the name; "sealed": one of them was locked
        self._doubt: dict[str, dict[str, Any]] = data.get("doubt", {})
        self._changed = False

    def of(self, item: str) -> dict[str, set[str]]:
        return {name: set(ids) for name, ids in self._of.get(item, {}).items()}

    def doubtful(self, name: str) -> set[str]:
        return set(self._doubt.get(title_key(name), {}).get("in", []))

    def keep(self, item: str, names: Mapping[str, Iterable[str]]) -> None:
        """What ``item`` keeps from now on (a name nothing holds is not kept)."""
        held = {name: sorted(ids) for name, ids in names.items() if ids}
        if held != self._of.get(item, {}):
            self._of.pop(item, None)
            if held:
                self._of[item] = held
            self._changed = True

    def taken(self, name: str, item: str, sealed: bool = False) -> None:
        """``item`` is now called ``name``: nobody else's links with it follow any more.
        ``sealed``: it is locked."""
        key = title_key(name)
        had: set[str] = set()
        for other in [i for i in self._of if i != item]:
            names = self.of(other)
            for old in [n for n in names if title_key(n) == key]:
                doubt = self._doubt.setdefault(key, {"in": [], "had": []})
                doubt["in"] = sorted(set(doubt["in"]) | (names.pop(old) - {DRAWN}))
                had.add(other)
                self._changed = True
            self.keep(other, names)
        if (found := self._doubt.get(key)) is not None:
            all_had = sorted(set(found["had"]) | had | {item})
            if all_had != found["had"] or (sealed and not found.get("sealed")):
                found["had"] = all_had
                found["sealed"] = bool(found.get("sealed")) or sealed
                self._changed = True

    def saved(self, sources: Collection[str], keys: Collection[str], present: bool = False) -> None:
        """These sources were saved: ``keys`` are link targets they lost (``present``: the ones
        they have, every other is lost)."""

        def lost(name: str) -> bool:
            return (title_key(name) in keys) is not present

        for item in list(self._of):
            names = self.of(item)
            self.keep(item, {n: ids - set(sources) if lost(n) else ids for n, ids in names.items()})
        for key, doubt in list(self._doubt.items()):
            self._doubted(key, [i for i in doubt["in"] if i not in sources or not lost(key)])

    def locked(self, item: str, drawings: Collection[str] = ()) -> None:
        """A note or board was locked. It keeps no name, and as a note it is no source any more;
        in the ``drawings`` it holds it stays unnamed (``DRAWN``)."""
        self.keep(item, {})
        for other in [i for i in self._of if i in drawings]:
            names = self.of(other)
            self.keep(other, {n: ids - {item} | {DRAWN} if item in ids else ids
                              for n, ids in names.items()})  # fmt: skip
        self.saved([item], (), present=True)
        for doubt in self._doubt.values():
            if item in doubt["had"] and not doubt.get("sealed"):
                doubt["sealed"] = self._changed = True

    def unlocked(self, note: str, keys: Collection[str], drawings: Collection[str]) -> None:
        """A note was opened again: ``keys`` are what it links to now. In its ``drawings`` it is a
        source like any other again."""
        for other in [i for i in self._of if i in drawings]:
            names = self.of(other)
            for name, ids in names.items():
                if DRAWN in ids:
                    ids.discard(DRAWN)
                    if title_key(name) in keys:
                        ids.add(note)
            self.keep(other, names)
        self.saved([note], keys, present=True)

    def gone(self, ids: Collection[str]) -> None:
        """Deleted for good."""
        for item in list(self._of):
            names = {} if item in ids else self.of(item)
            self.keep(item, {n: held - set(ids) for n, held in names.items()})
        for key, doubt in list(self._doubt.items()):
            self._doubted(key, [i for i in doubt["in"] if i not in ids])

    def _doubted(self, key: str, sources: list[str]) -> None:
        if sources != self._doubt[key]["in"]:
            self._changed = True
            self._doubt[key]["in"] = sources
            if not sources:
                del self._doubt[key]

    def _unseal(self) -> None:
        """A name a locked item had goes, unless an open one is called it or keeps it."""
        sealed = {key for key, doubt in self._doubt.items() if doubt.get("sealed")}
        if not sealed:
            return
        needed = {title_key(n) for names in self._of.values() for n in names}
        shut = set(self._uow.notes.locked_ids())
        needed |= {title_key(t) for i, t, _, _ in self._uow.notes.titles() if i not in shut}
        if any(key.startswith("board:") for key in sealed):
            boards = (b for b, _ in self._uow.boards.all())
            needed |= {title_key(f"board:{b.title}") for b in boards if not b.locked}
        for key in sealed - needed:
            del self._doubt[key]
            self._changed = True

    def save(self) -> None:
        self._unseal()
        if self._changed:
            self._uow.settings.set_kept_links({"of": self._of, "doubt": self._doubt})
            self._changed = False


def name_taken(uow: UnitOfWork, name: str, item: str, sealed: bool = False) -> None:
    """``item`` has this name now (made, restored): nobody else's links with it follow theirs."""
    kept = KeptLinks(uow)
    kept.taken(name, item, sealed)
    kept.save()


def purged(uow: UnitOfWork, ids: Collection[str]) -> None:
    kept = KeptLinks(uow)
    kept.gone(ids)
    kept.save()
