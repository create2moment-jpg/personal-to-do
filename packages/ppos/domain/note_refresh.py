"""Bringing a note the app wrote up to date without touching what its owner did with it.

The app never decides which lines are the owner's: every line of the note stays, in its order. Only
what is new since the app last wrote is put in, at the end of the part it belongs to, or, when that
part cannot be told for certain (its heading was deleted, renamed or is there twice), above
everything else as a part of its own.
"""

from __future__ import annotations

import html
import re
from collections.abc import Iterable, Sequence

from ppos.domain.note_content import front_matter_end, insert, open_at_end, parts
from ppos.domain.wikilinks import heading_key
from ppos.shared.errors import ValidationError

Fresh = Sequence[tuple[str, str]]  # (heading, "" for the lines above the first one; the text)

_TAG = re.compile(r"</?[a-zA-Z][^<>]*>")
_MARK = re.compile(r"^(?:[\s>]|[-*+](?=\s|$)|\d{1,9}[.)](?=\s)|\[[ xX]\](?=\s))+")
_ONE_THING = re.compile(r"^\s*(?:```|~~~|\$\$|\||<|#{1,6}\s)", re.MULTILINE)  # not cut into lines
# code and tables that start at the margin: each stays whole, the lines around them do not
_BLOCK = re.compile(
    r"^(?:(?P<fence>`{3,}|~{3,}).*\n(?:.*\n)*?(?P=fence)[`~]*[ \t]*|\|.*(?:\n\|.*)*)$", re.MULTILINE
)


def _plain(line: str) -> str:
    """A line as it is compared: without its bullet, tick, emphasis and tags."""
    text = _MARK.sub("", _TAG.sub("", line))
    text = html.unescape(re.sub(r"\\([^\w\s])", r"\1", text))
    return " ".join(re.sub(r"[*_~=`]", "", text).split()).casefold()


def _key(heading: str) -> str:
    return heading_key(_TAG.sub("", heading))


def write(fresh: Fresh) -> str:
    """The note as the app writes it when it is new."""
    out = [f"## {h}\n{text}".rstrip("\n") if h else text.rstrip("\n") for h, text in fresh]
    return "\n\n".join(x for x in out if x) + "\n"


def _sections(body: str, key: str) -> list[tuple[int, str]]:
    """Every part under a heading of this name: (its number in ``parts``, its text)."""
    all_ = parts(body)
    if not key:
        return [(-1, body[: all_[0].start] if all_ else body)]
    out = []
    for i, p in enumerate(all_):
        if _key(p.text) == key:
            after = (q.start for q in all_[i + 1 :] if q.level <= p.level)
            out.append((i, body[p.start : next(after, len(body))]))
    return out


def _items(text: str) -> list[list[str]]:
    """The text as lines, each with the indented lines that belong to it."""
    out: list[list[str]] = []
    for line in text.splitlines():
        if not line.strip():
            continue
        if out and line[0].isspace():
            out[-1].append(line)
        else:
            out.append([line])
    return out


def _news(text: str, known: str) -> str:
    """What of ``text`` is not in ``known`` yet."""
    have = {_plain(line) for line in known.splitlines()} | {""}
    if _ONE_THING.search(_BLOCK.sub("", text)):  # headings, formulas, HTML, code never closed
        return "" if all(_plain(x) in have for x in text.splitlines()) else text.strip("\n")
    out: list[str] = []
    at = 0
    for block in _BLOCK.finditer(text):
        out += _new_lines(text[at : block.start()], have)
        if any(_plain(x) not in have for x in block[0].splitlines()):
            out += [*([""] if out else []), block[0], ""]
        at = block.end()
    out += _new_lines(text[at:], have)
    return "\n".join(out).strip("\n")


def _new_lines(text: str, have: set[str]) -> list[str]:
    out: list[str] = []
    for head, *below in _items(text):
        if _plain(head) not in have:
            out += [head, *below]
        elif fresh := [x for x in below if _plain(x) not in have]:
            out += [head, *fresh]
    return out


def add_news(
    body: str,
    fresh: Fresh,
    written: Iterable[str],
    nothing: Sequence[str] = (),
    anywhere: bool = False,
    as_is: bool = False,
) -> str:
    """``body`` with what is new in ``fresh``. ``written``: the texts the app gave this note before.
    A line that was in one of them and is gone was taken out by the owner: it is not news.
    ``nothing``: lines that only say that there is nothing ("- none on file").
    ``anywhere``: a line that is in any part of the note is not news. ``as_is``: all of ``fresh``
    goes in (the caller has looked already)."""
    before = list(written)
    apart: list[tuple[str, str]] = []
    last: list[str] = []
    out = body
    above = ""  # the part before this one in the note
    for heading, text in fresh:
        key = _key(heading)
        here = _sections(out, key)
        said = [t for old in before for _i, t in _sections(old, key)]
        # not certain where the part is (or its text has headings of its own): look everywhere
        known = said + ([here[0][1]] if len(here) == 1 and not anywhere else [body])
        if _ONE_THING.search(text):
            known += [body, *before]
        news = text if as_is else _news(text, "\n".join([*known, *nothing]))
        found = len(here) == 1 and bool(heading)
        if news and open_at_end(news):  # it would swallow what comes after it
            last.append(write([(heading, news)]))
        elif news:
            try:
                if found:
                    out = _under(out, here[0][0], news)
                elif not heading:
                    out = _on_top(out, news, here[0][1])
                elif not here and not said and len(near := _sections(out, above)) == 1 and above:
                    out = insert(out, write([(heading, news)]), near[0][0])  # a part of its own
                else:
                    apart.append((heading, news))
            except ValidationError:  # it ends in a code block or comment that is never closed
                apart.append((heading, news))
        above = key if found else above
    if apart:
        out = _on_top(out, write(apart), "")
    for piece in last:
        out = f"{out.rstrip()}{_eol(out) * 2}{piece}"
    return out


def _eol(body: str) -> str:
    return "\r\n" if "\r\n" in body else "\n"


def _under(body: str, part: int, news: str) -> str:
    """At the end of all that is under a heading, its sub-headings too."""
    all_ = parts(body)
    last = part
    while last + 1 < len(all_) and all_[last + 1].level > all_[part].level:
        last += 1
    return insert(body, news, last)


def _on_top(body: str, news: str, after: str) -> str:
    """Above the first heading (behind ``after``), or above everything but the front matter."""
    at = len(after) if after.strip() else front_matter_end(body)
    head, rest = body[:at], body[at:]
    eol = _eol(body)
    piece = news.strip("\n").replace("\n", eol)
    if not after.strip():
        if head and not head.endswith("\n"):  # front matter up to the very end of the note
            head += eol
        return f"{head}{piece}{eol * 2}{rest}"
    if open_at_end(head):
        raise ValidationError("never closed")
    return f"{head.rstrip()}{eol * 2}{piece}{eol * 2}{rest}"
