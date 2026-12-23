"""Words in pictures of notes and boards, found by search (B-129).

Read on this computer only, and only when asked for: the setting, or one picture at a time. The
words are kept apart from the note, never go to the search index or the assistant, and are gone when
the picture's note or board is locked.
"""

from __future__ import annotations

import logging
import re
import threading
from collections.abc import Callable
from dataclasses import dataclass

from ppos.application.pictures import LockedPictures
from ppos.application.ports import UnitOfWorkFactory
from ppos.application.settings import SettingsService
from ppos.domain.pictures import Picture
from ppos.domain.search_query import Term, parse
from ppos.domain.settings import WorkspaceSettings
from ppos.shared.clock import Clock
from ppos.shared.errors import PposError, ReadingStoppedError, ValidationError

log = logging.getLogger("ppos.picture_text")

SHOWN = 8  # hits in one search
AROUND = 40  # letters of the text shown on each side of a match


@dataclass(frozen=True)
class PictureHit:
    entity_type: str  # note or board
    entity_id: str
    title: str
    snippet: str  # the words read, the match in [ ]
    picture: str  # its file name, to show it


def _find(term: Term, text: str) -> re.Match[str] | None:
    """Plain words match by their beginning; quoted and left-out ones as whole words, in order."""
    if term.words[0].lower() not in text.lower():
        return None  # much quicker than the pattern, and most texts end here
    words = r"\W+".join(map(re.escape, term.words))
    end = r"(?!\w)" if term.quoted or term.minus else ""
    return re.search(rf"(?<!\w){words}{end}", text, re.IGNORECASE)


class PictureTextService:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        settings: SettingsService,
        pictures: LockedPictures,
        read: Callable[[bytes], str],
        available: Callable[[], bool],
        clock: Clock,
    ) -> None:
        self._uow = uow
        self._settings = settings
        self._pictures = pictures
        self._read = read
        self.available = available
        self._clock = clock
        self._one = threading.Lock()  # one picture at a time
        self._hands = 0  # reads asked for by hand: they go before the queue
        # the settings under which there was nothing to do; a change or a restore makes new ones
        self._idle: WorkspaceSettings | None = None
        self.should_stop: Callable[[], bool] = lambda: False  # a restore is waiting

    def status(self) -> tuple[bool, bool, int, int]:
        """(switched on, can read here, pictures read, pictures still to read)."""
        with self._uow.read() as uow:
            owners, texts = uow.picture_text.owners(), uow.picture_text.texts()
        return (
            self._settings.get().picture_text,
            self.available(),
            len(texts.keys() & owners.keys()),
            len(owners.keys() - texts.keys()),
        )

    def read(self, picture: Picture) -> int:
        """Read one picture because someone asked for it; how many words it has."""
        self._hands += 1
        try:
            return self._read_one(picture, by_hand=True)
        finally:
            self._hands -= 1

    def _read_one(self, picture: Picture, by_hand: bool) -> int:
        if not self.available():
            raise ValidationError("reading pictures needs Tesseract on this computer")
        with self._one:
            if self.should_stop():
                raise ReadingStoppedError("the reading was stopped; try again in a moment")
            with self._uow.read() as uow:
                if picture not in uow.picture_text.owners():
                    raise ValidationError("this picture is not in an open note or board")
            text = ""
            try:
                data, locked = self._pictures.read(picture)
                if not locked:
                    text = " ".join(self._read(data).split())
            except ReadingStoppedError:
                raise  # nothing is kept: it is read later
            except (PposError, OSError) as exc:  # kept as read without words: not tried again
                log.warning("a picture could not be read (%s)", type(exc).__name__)
            with self._uow() as uow:  # under the write lock: locked meanwhile means nothing is kept
                if picture not in uow.picture_text.owners():
                    return 0
                if not by_hand and not self._settings.get().picture_text:
                    return 0  # switched off while it was read
                uow.picture_text.put(picture, text, self._clock.now().isoformat())
                self._idle = None
                uow.commit()
            return len(text.split())

    def step(self) -> bool:
        """One step of the background reading: words of pictures no note or board shows openly go,
        and, when switched on, the next picture is read. True: one was read."""
        settings = self._settings.get()
        on = settings.picture_text
        if settings is self._idle:
            return False  # switched off and nothing kept: the database is not even opened
        with self._uow.read() as uow:
            texts = uow.picture_text.texts()
            if not on and not texts:  # never asked for: no note is looked at
                self._idle = settings
                return False
            owners = uow.picture_text.owners()
        stale = texts.keys() - owners.keys()
        if stale:
            with self._uow() as uow:
                gone = texts.keys() - uow.picture_text.owners().keys()
                if uow.picture_text.forget(gone):
                    uow.wipe()
                uow.commit()
        todo = owners.keys() - texts.keys()
        if not todo or not on or not self.available() or self._hands or self.should_stop():
            return False
        try:
            self._read_one(min(todo), by_hand=False)
        except ReadingStoppedError:
            return False
        return True

    def find(self, query: str) -> list[PictureHit]:
        """Pictures whose words match. With tag:, person: or in: nothing: those sort items."""
        q = parse(query)
        if not q.wanted or q.filters:
            return []
        hits: list[PictureHit] = []
        with self._uow.read() as uow:
            texts = uow.picture_text.texts()
            owners = uow.picture_text.owners() if texts else {}
            for picture, text in texts.items():
                found = [_find(t, text) for t in q.wanted]
                first = found[0]
                if picture not in owners or first is None or None in found:
                    continue
                if any(_find(t, text) for t in q.left_out):
                    continue
                a, b = first.span()
                snippet = (
                    ("…" if a > AROUND else "")
                    + f"{text[max(0, a - AROUND) : a]}[{text[a:b]}]{text[b : b + AROUND]}"
                    + ("…" if len(text) > b + AROUND else "")
                )
                kind, ident, title = owners[picture][0]
                hits.append(PictureHit(kind, ident, title, snippet, picture.name))
                if len(hits) == SHOWN:
                    break
        return hits
