"""What locked things are called elsewhere, taken out of everything the model is shown.

A locked note or board is not read at all. Its title can still stand in other places: a
``[[link]]``, a link to its address, the line a task was made from, a meeting's box. A link is
blanked when it names something locked; a locked title written out is blanked too,
however it is written: texts are compared without case, markdown signs, colour tags and the
width of white space. Blank a whole text first and cut it afterwards."""

from __future__ import annotations

import html
import re
import unicodedata
from collections.abc import Callable
from urllib.parse import unquote

from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.domain import hidden
from ppos.domain.hidden import placeholder

_WIKI = re.compile(r"\[\[([^\[\]\n]{1,300})\]\]")
_AS_STORED = re.compile(r"\\?\[\\?\[([^\[\]\n]{1,300}?)\\?\]\\?\]")  # the editor may escape them
# every repeat has a limit: blanking must stay quick whatever a text is made of
_TO = r"(?:https?://[^\s()<>\[\]\"'#]{0,200}?/?)?#/(?:notes|boards)/([A-Za-z0-9-]{1,64})"
_ADDRESS = re.compile(
    rf"\[(?:[^\[\]\\\n]|\\.){{0,300}}\]\({_TO}[^)\n]{{0,200}}\)|<?{_TO}(?:~[A-Za-z0-9-]{{1,64}})?>?"
)
# what the comparison reads past, or reads as something else
_TAG = re.compile(r"</?([A-Za-z][A-Za-z0-9-]{0,30})(?![A-Za-z0-9-])[^<>]{0,300}>")
# what a raw tag says of itself: read past with the tag in a comparison, so looked into apart
_SAID = re.compile(
    r"""(?<![\w-])((?:alt|title)\s*=\s*)("[^"<>]{0,300}"|'[^'<>]{0,300}')""", re.IGNORECASE
)
_BLOCKS = {"br", "p", "div", "li", "ul", "ol", "tr", "td", "th", "table", "hr", "pre",
           "blockquote", "h1", "h2", "h3", "h4", "h5", "h6"}  # fmt: skip
_ENTITY = re.compile(r"&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,30});")
_PERCENT = re.compile(r"(?:%[0-9A-Fa-f]{2})+")
# a new line, with the signs of a quote, list, heading or box at its start
_LINE = re.compile(r"\n(?:[ \t\r]*(?:>|(?:[-*+•]|\d{1,3}[.)]|#{1,6}|\[[ xX]?\])(?=\s)))*")
_ALIAS = re.compile(r"\[\[[^\[\]\n|]{0,300}\|")  # [[target|words shown]]
_TARGET = re.compile(r"\]\([^()\s]{0,500}(?:[ \t]\"[^\"\n]{0,200}\")?\)")  # [words](address)
_SIGNS = "*_`~=\\[]"
# titles too short or too plain to blank wherever they are written
_PLAIN = {"untitled", "untitled note", "note", "board", "todo", "plan", "notes", "meeting"}


def _fold(text: str, links: bool = True) -> tuple[str, list[int], list[int]]:
    """The text as it is compared, and for each of its letters where it stands in ``text``.
    ``links``: of a link only the words it shows are read, so a title half in a link is whole."""
    out: list[str] = []
    starts: list[int] = []
    ends: list[int] = []

    def put(piece: str, i: int, j: int) -> None:
        for ch in unicodedata.normalize("NFKC", unicodedata.normalize("NFKC", piece).casefold()):
            if ch.isspace():
                if out and out[-1] == " ":
                    ends[-1] = j
                    continue
                ch = " "
            elif ch in _SIGNS or unicodedata.category(ch) == "Cf":  # not seen
                continue
            out.append(ch)
            starts.append(i)
            ends.append(j)

    i, size = 0, len(text)
    while i < size:
        c = text[i]
        if c == "<" and (m := _TAG.match(text, i)):
            if m[1].lower() in _BLOCKS:
                put(" ", i, m.end())
        elif c == "&" and (m := _ENTITY.match(text, i)):
            put(html.unescape(m[0]), i, m.end())
        elif c == "%" and (m := _PERCENT.match(text, i)):
            put(unquote(m[0]), i, m.end())
        elif c == "\n" and (m := _LINE.match(text, i)):
            put(" ", i, m.end())
        elif (links and c == "[" and (m := _ALIAS.match(text, i))) or (
            links and c == "]" and (m := _TARGET.match(text, i))
        ):
            pass
        else:
            j = i + 1
            while j < size and unicodedata.combining(text[j]):
                j += 1
            put(text[i:j], i, j)
            i = j
            continue
        i = m.end()
    return "".join(out), starts, ends


def _norm(title: str) -> str:
    return _fold(title)[0].strip()


class Veil:
    def __init__(self, uow: UnitOfWork) -> None:
        notes = uow.notes.lock_titles()
        boards = [b for gone in (False, True) for b, _ in uow.boards.all(trashed=gone)]
        in_trash = uow.notes.trashed(100_000, 0)
        self.ids = {i for i, _, locked in notes if locked} | {b.id for b in boards if b.locked}
        self.ids |= {i for i, _, _, locked in in_trash if locked}
        titles = [t for _, t, locked in notes if locked] + [b.title for b in boards if b.locked]
        titles += [t for _, t, _, locked in in_trash if locked]
        # what a locked note was called before, where that is still known without the password
        titles += [t for _, _, t in uow.notes.older_titles()]
        self._locked = {_norm(t) for t in titles} - {""}
        self._code = {t: placeholder(n) for n, t in enumerate(sorted(self._locked), 1)}
        names = {i: _norm(t) for i, t, locked in notes if locked}
        names |= {i: _norm(t) for i, t, _, locked in in_trash if locked}
        names |= {b.id: _norm(b.title) for b in boards if b.locked}
        self._by_id = {i: self._code.get(t, placeholder(0)) for i, t in names.items()}
        self._names = sorted(
            (t for t in self._locked if len(t) >= 4 and t not in _PLAIN), key=len, reverse=True
        )
        self._find = re.compile("|".join(map(re.escape, self._names))) if self._names else None
        self._used: set[int] = set()  # placeholders that stand in what was sent
        self._own: set[str] = set()  # what the person wrote that looks like a changed one

    def note(self, text: str) -> None:
        """A text of the person's that goes to the model as it is."""
        self._own |= hidden.forms(text)

    def read(self, answer: str) -> str:
        """A model's answer, before anything is taken from it."""
        return hidden.put_right(answer, self._used, self._own)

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
            (m[1] or m[2]) in self.ids for m in (_ADDRESS.finditer(text) if "#/" in text else ())
        )

    def _said(self, text: str, put: Callable[[str], str]) -> str:
        """``put`` on what the ``alt`` and ``title`` of each raw tag say."""
        if not self._find or "<" not in text:
            return text

        def value(m: re.Match[str]) -> str:
            quoted = m[2]
            return f"{m[1]}{quoted[0]}{put(quoted[1:-1])}{quoted[-1]}"

        return _TAG.sub(lambda tag: _SAID.sub(value, tag[0]), text)

    def scrub(self, text: str, cut: bool = False) -> str:
        """``cut``: the text is the start of a longer one, so it may end inside a title."""
        self.note(text)
        before = hidden.numbers(text)
        text = _WIKI.sub(lambda m: self._code.get(self._target(m[1]), m[0]), text)
        if "#/" in text:  # no address without it
            text = _ADDRESS.sub(lambda m: self._address(m), text)
        if self._find:
            text = self._said(text, lambda said: self._blank(said, False))
            text = self._blank(text, cut or text.endswith("…"))
        self._used |= hidden.numbers(text) - before
        # data cannot close its own fence
        return re.sub(r">{3,}", ">>", re.sub(r"<{3,}", "<<", text))

    def _address(self, m: re.Match[str]) -> str:
        found = m[1] or m[2]
        return self._by_id.get(found, placeholder(0)) if found in self.ids else m[0]

    def _spans(self, text: str, links: bool, cut: bool) -> list[tuple[int, int, str]]:
        """Where ``text`` says a locked title."""
        assert self._find
        folded, starts, ends = _fold(text, links)
        size = len(folded)

        # a word's end as it is read, or as it is written (formatting may glue words together)
        def begins(a: int) -> bool:
            return (
                a == 0
                or not folded[a - 1].isalnum()
                or starts[a] == 0
                or not text[starts[a] - 1].isalnum()
            )

        def stops(b: int) -> bool:
            return (
                b == size
                or not folded[b].isalnum()
                or ends[b - 1] >= len(text)
                or not text[ends[b - 1]].isalnum()
            )

        spans: list[tuple[int, int, str]] = []
        at = 0
        while m := self._find.search(folded, at):
            a = m.start()
            at = a + 1
            if not begins(a):
                continue
            for name in self._names:  # longest first
                if folded.startswith(name, a) and stops(a + len(name)):
                    spans.append((starts[a], ends[a + len(name) - 1], name))
                    at = a + len(name)
                    break
        if cut:
            body = folded.rstrip(" .…")
            for name in self._names:
                for n in range(min(len(name) - 1, len(body)), 3, -1):
                    a = len(body) - n
                    if body.endswith(name[:n]) and begins(a):
                        spans.append((starts[a], len(text), name))
                        break
        return spans

    def mask(self, text: str, held: dict[str, str], whole: bool = False) -> str:
        """For a text that comes back into the person's own work (a drawing): each locked name
        gets a placeholder of its own, and ``restore`` puts it back into what the model wrote.
        Line by line: what stands on two lines of a drawing is two things. ``whole``: the text is
        prose, where a title can be wrapped from one line onto the next."""
        self.note(text)
        # a link to something locked, also under a name too short or plain to be blanked alone
        if "[" in text:
            text = _AS_STORED.sub(
                lambda m: self._hold(m[0], held) if self._target(m[1]) in self._locked else m[0],
                text,
            )
        if "#/" in text:
            text = _ADDRESS.sub(
                lambda m: self._hold(m[0], held) if (m[1] or m[2]) in self.ids else m[0], text
            )
        if not self._find:
            return text
        text = self._said(text, lambda said: self._mask_written(said, held))
        lines = [text] if whole else text.split("\n")
        return "\n".join(self._mask_written(line, held) for line in lines)

    def _mask_written(self, line: str, held: dict[str, str]) -> str:
        out, done = [], 0
        spans = self._spans(line, True, False)
        if "](" in line or "|" in line:  # and as written: an address can hold a title
            spans += self._spans(line, False, False)
        for a, b, _ in sorted(spans):
            if a >= done:
                out += [line[done:a], self._hold(line[a:b], held)]
            done = max(done, b)
        out.append(line[done:])
        return "".join(out)

    def _hold(self, said: str, held: dict[str, str]) -> str:
        """The placeholder that stands for ``said`` until ``restore``."""
        word = next((k for k, v in held.items() if v == said), "")
        if not word:
            word = placeholder(len(held) + 1)
            held[word] = said
            self._used.add(len(held))
        return word

    def _blank(self, text: str, cut: bool) -> str:
        spans = self._spans(text, True, cut)
        if "](" in text or "|" in text:  # and as written: an address can hold a title
            spans += self._spans(text, False, cut)
        out, done = [], 0
        for a, b, name in sorted(spans):
            if a >= done:
                out += [text[done:a], self._code[name]]
            done = max(done, b)
        out.append(text[done:])
        return "".join(out)


def restore(text: str, held: dict[str, str]) -> str:
    """What ``Veil.mask`` took out, put back: only a whole placeholder is one."""
    for word, name in held.items():
        text = text.replace(word, name)
    return text


def veil_now(uow: UnitOfWorkFactory) -> Veil:
    with uow.read() as held:
        return Veil(held)
