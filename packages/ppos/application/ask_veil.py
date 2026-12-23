"""What locked things are called elsewhere, taken out of everything the model is shown.

A locked note or board is not read at all. Its title can still stand in other places: a
``[[link]]``, a link to its address, the line a task was made from, a meeting's box. A link is
kept only when it names something that is open; a locked title written out is blanked too,
however it is written: texts are compared without case, markdown signs, colour tags and the
width of white space. Blank a whole text first and cut it afterwards."""

from __future__ import annotations

import re
import unicodedata

from ppos.application.ports import NoteQuery, UnitOfWork

GONE = "(locked)"
_WIKI = re.compile(r"\[\[([^\[\]\n]{1,300})\]\]")
_TO = r"(?:https?://[^\s()<>\[\]\"']*?/?)?#/(?:notes|boards)/([A-Za-z0-9-]+)"
_ADDRESS = re.compile(rf"\[[^\]\n]{{0,300}}\]\({_TO}[^)\n]*\)|<?{_TO}(?:~[A-Za-z0-9-]+)?>?")
_SIGNS = re.compile(r"</?[A-Za-z][^<>]{0,300}>|[*_`~=\\]")  # tags and markdown signs
# titles too short or too plain to blank wherever they are written
_PLAIN = {"untitled", "untitled note", "note", "board", "todo", "plan", "notes", "meeting"}


def _fold(text: str) -> tuple[str, list[int], list[int]]:
    """The text as it is compared, and for each of its letters where it stands in ``text``."""
    out: list[str] = []
    starts: list[int] = []
    ends: list[int] = []
    i, size = 0, len(text)
    while i < size:
        c = text[i]
        if c in "<*_`~=\\" and (m := _SIGNS.match(text, i)):
            i = m.end()
            continue
        j = i + 1
        while j < size and unicodedata.combining(text[j]):
            j += 1
        if unicodedata.category(c) != "Cf":  # zero width and direction signs are not seen
            piece = unicodedata.normalize("NFKC", text[i:j]).casefold()
            for ch in unicodedata.normalize("NFKC", piece):
                if ch.isspace():
                    if out and out[-1] == " ":
                        ends[-1] = j
                        continue
                    ch = " "
                out.append(ch)
                starts.append(i)
                ends.append(j)
        i = j
    return "".join(out), starts, ends


def _norm(title: str) -> str:
    return _fold(title)[0].strip()


class Veil:
    def __init__(self, uow: UnitOfWork) -> None:
        notes = uow.notes.find(NoteQuery(limit=100_000))
        boards = [b for gone in (False, True) for b, _ in uow.boards.all(trashed=gone)]
        in_trash = uow.notes.trashed(100_000, 0)
        self.ids = {n.id for n in notes if n.locked} | {b.id for b in boards if b.locked}
        self.ids |= {i for i, _, _, locked in in_trash if locked}
        titles = [n.title for n in notes if n.locked] + [b.title for b in boards if b.locked]
        titles += [t for _, t, _, locked in in_trash if locked]
        self._open = {_norm(n.title) for n in notes if not n.locked}
        self._open |= {_norm(b.title) for b in boards if not b.locked}
        self._locked = {_norm(t) for t in titles}
        self._names = sorted(
            (t for t in self._locked if len(t) >= 4 and t not in _PLAIN), key=len, reverse=True
        )
        self._find = (
            re.compile(r"(?<!\w)(?:" + "|".join(map(re.escape, self._names)) + r")(?!\w)")
            if self._names
            else None
        )

    def has_more_than(self, earlier: Veil) -> bool:
        """Something was locked, or a locked thing renamed, since ``earlier`` was read."""
        return not (self.ids <= earlier.ids and self._locked <= earlier._locked)

    @staticmethod
    def _target(inner: str) -> str:
        target = _norm(inner.replace("\\", "").split("|")[0].split("#")[0])
        return target[6:].strip() if target.startswith("board:") else target

    def tied(self, text: str) -> bool:
        """Links to something locked: a task that does is left out altogether."""
        return any(self._target(m[1]) in self._locked for m in _WIKI.finditer(text)) or any(
            (m[1] or m[2]) in self.ids for m in _ADDRESS.finditer(text)
        )

    def scrub(self, text: str, cut: bool = False) -> str:
        """``cut``: the text is the start of a longer one, so it may end inside a title."""
        text = _WIKI.sub(lambda m: m[0] if self._target(m[1]) in self._open else GONE, text)
        text = _ADDRESS.sub(lambda m: GONE if (m[1] or m[2]) in self.ids else m[0], text)
        if self._find:
            text = self._blank(text, cut or text.endswith("…"))
        # data cannot close its own fence
        return re.sub(r">{3,}", ">>", re.sub(r"<{3,}", "<<", text))

    def _blank(self, text: str, cut: bool) -> str:
        assert self._find
        folded, starts, ends = _fold(text)
        spans = [(starts[m.start()], ends[m.end() - 1]) for m in self._find.finditer(folded)]
        if cut:
            body = folded.rstrip(" .…")
            for name in self._names:
                for n in range(min(len(name) - 1, len(body)), 3, -1):
                    at = len(body) - n
                    if body.endswith(name[:n]) and (at == 0 or not body[at - 1].isalnum()):
                        spans.append((starts[at], len(text)))
                        break
        out, done = [], 0
        for a, b in sorted(spans):
            if a >= done:
                out += [text[done:a], GONE]
            done = max(done, b)
        out.append(text[done:])
        return "".join(out)
