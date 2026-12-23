"""What locked things are called elsewhere, taken out of everything the model is shown.

A locked note or board is not read at all. Its title can still stand in other places: a
``[[link]]``, a link to its address, the line a task was made from, a meeting's box. A link is
kept only when it names something that is open; a locked title written out is blanked too."""

from __future__ import annotations

import re

from ppos.application.ports import NoteQuery, UnitOfWork
from ppos.domain.wikilinks import title_key

GONE = "(locked)"
_WIKI = re.compile(r"\[\[([^\[\]\n]{1,300})\]\]")
_ADDRESS = re.compile(r"\[[^\]\n]{0,300}\]\(#/(?:notes|boards)/([A-Za-z0-9-]+)[^)\n]*\)")
# titles too short or too plain to blank wherever they are written
_PLAIN = {"untitled", "untitled note", "note", "board", "todo", "plan", "notes", "meeting"}


class Veil:
    def __init__(self, uow: UnitOfWork) -> None:
        notes = uow.notes.find(NoteQuery(limit=100_000))
        boards = [b for gone in (False, True) for b, _ in uow.boards.all(trashed=gone)]
        in_trash = uow.notes.trashed(100_000, 0)
        self.ids = {n.id for n in notes if n.locked} | {b.id for b in boards if b.locked}
        self.ids |= {i for i, _, _, locked in in_trash if locked}
        titles = [n.title for n in notes if n.locked] + [b.title for b in boards if b.locked]
        titles += [t for _, t, _, locked in in_trash if locked]
        self._open = {title_key(n.title) for n in notes if not n.locked}
        self._open |= {title_key(b.title) for b in boards if not b.locked}
        names = sorted(
            {t.strip() for t in titles if len(t.strip()) >= 4 and t.strip().lower() not in _PLAIN},
            key=len,
            reverse=True,
        )
        self._locked = {title_key(t) for t in titles}
        self._names = (
            re.compile(
                r"(?<!\w)(?:" + "|".join(re.escape(t) for t in names) + r")(?!\w)", re.IGNORECASE
            )
            if names
            else None
        )

    @staticmethod
    def _target(inner: str) -> str:
        target = inner.replace("\\", "").split("|")[0].split("#")[0].strip()
        return title_key(target[6:] if target.lower().startswith("board:") else target)

    def tied(self, text: str) -> bool:
        """Links to something locked: a task that does is left out altogether."""
        return any(self._target(m[1]) in self._locked for m in _WIKI.finditer(text)) or any(
            m[1] in self.ids for m in _ADDRESS.finditer(text)
        )

    def scrub(self, text: str) -> str:
        text = _WIKI.sub(lambda m: m[0] if self._target(m[1]) in self._open else GONE, text)
        text = _ADDRESS.sub(lambda m: GONE if m[1] in self.ids else m[0], text)
        text = self._names.sub(GONE, text) if self._names else text
        return text.replace("<<<", "<").replace(">>>", ">")  # data cannot close its own fence
