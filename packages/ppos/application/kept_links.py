"""The earlier names links still have, when they could not follow a rename.

A later rename takes them along, but only where they meant the same item when the rename went
wrong. Per name the sources that held it then are kept; a source is dropped once it is saved
without the link, and the name is dropped once another item is given it. In doubt a link is left
alone: one that stays old can be corrected by hand, a wrong one is not noticed.

``name``: as written in ``[[...]]`` (a board's is ``board:Name``). ``item``: its note or board id.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping

from ppos.application.ports import UnitOfWork
from ppos.domain.wikilinks import title_key


class KeptLinks:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow
        data = uow.settings.kept_links()
        # item -> name -> the sources whose link meant the item
        self._of: dict[str, dict[str, list[str]]] = data.get("of", {})
        # title key -> sources that meant another item than the one holding the name after it
        self._doubt: dict[str, list[str]] = data.get("doubt", {})
        self._changed = False

    def of(self, item: str) -> dict[str, set[str]]:
        return {name: set(ids) for name, ids in self._of.get(item, {}).items()}

    def doubtful(self, name: str) -> set[str]:
        return set(self._doubt.get(title_key(name), []))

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
                self._doubt[key] = sorted(self.doubtful(old) | names.pop(old))
                self._changed = True
            self.keep(other, names)

    def saved(self, sources: Collection[str], keys: Collection[str], present: bool = False) -> None:
        """These sources were saved: ``keys`` are link targets they lost (``present``: the ones
        they have, every other is lost)."""

        def lost(name: str) -> bool:
            return (title_key(name) in keys) is not present

        for item in list(self._of):
            names = self.of(item)
            self.keep(item, {n: ids - set(sources) if lost(n) else ids for n, ids in names.items()})
        for key, ids in list(self._doubt.items()):
            left = [i for i in ids if i not in sources or not lost(key)]
            if left != ids:
                self._changed = True
                self._doubt[key] = left
                if not left:
                    del self._doubt[key]

    def gone(self, ids: Collection[str]) -> None:
        """Deleted for good."""
        for item in list(self._of):
            names = {} if item in ids else self.of(item)
            self.keep(item, {n: held - set(ids) for n, held in names.items()})
        for key, held in list(self._doubt.items()):
            left = [i for i in held if i not in ids]
            if left != held:
                self._changed = True
                self._doubt[key] = left
                if not left:
                    del self._doubt[key]

    def save(self) -> None:
        if self._changed:
            self._uow.settings.set_kept_links({"of": self._of, "doubt": self._doubt})
            self._changed = False


def name_taken(uow: UnitOfWork, name: str, item: str) -> None:
    """``item`` has this name now (made, restored): nobody else's links with it follow theirs."""
    kept = KeptLinks(uow)
    kept.taken(name, item)
    kept.save()


def purged(uow: UnitOfWork, ids: Collection[str]) -> None:
    kept = KeptLinks(uow)
    kept.gone(ids)
    kept.save()
