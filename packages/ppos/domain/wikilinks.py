"""Obsidian-style [[wikilinks]] between notes: parsing, renaming, mentions.

Supported forms: ``[[Title]]``, ``[[Title|shown text]]``, ``[[Title#Heading]]``.
The editor stores Markdown and may escape brackets (``\\[\\[Title\\]\\]``), so
both spellings are recognised and preserved. Links inside code spans and fenced
code blocks are ignored, as in Obsidian.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass

# [[ ... ]] with optionally escaped brackets; the inner part may not span lines.
_LINK = re.compile(r"(\\?\[\\?\[)([^\[\]\n]+?)(\\?\]\\?\])")
_FENCE = re.compile(r"^(```|~~~).*?^\1", re.MULTILINE | re.DOTALL)
_CODE_SPAN = re.compile(r"`[^`\n]+`")
_UNESCAPE = re.compile(r"\\([\\`*_{}\[\]()#+\-.!|<>~])")
_ESC_PIPE = "\\|"


@dataclass(frozen=True)
class WikiLink:
    target: str  # note title as written (unescaped)
    heading: str | None
    alias: str | None
    start: int
    end: int

    @property
    def key(self) -> str:
        return title_key(self.target)


def title_key(title: str) -> str:
    """Titles match case-insensitively, ignoring repeated whitespace."""
    return " ".join(title.split()).casefold()


def _unescape(s: str) -> str:
    return _UNESCAPE.sub(r"\1", s)


def _code_ranges(body: str) -> list[tuple[int, int]]:
    if "`" not in body and "~~~" not in body:
        return []  # most notes: no need to run both patterns over the text
    ranges = [(m.start(), m.end()) for m in _FENCE.finditer(body)]
    ranges += [(m.start(), m.end()) for m in _CODE_SPAN.finditer(body)]
    return ranges


def _in(ranges: list[tuple[int, int]], pos: int) -> bool:
    return any(a <= pos < b for a, b in ranges)


def _split_inner(inner: str) -> tuple[str, str | None, str | None]:
    raw = inner.replace(_ESC_PIPE, "|")
    target, _, alias = raw.partition("|")
    target, _, heading = target.partition("#")
    return (
        _unescape(target).strip(),
        (_unescape(heading).strip() or None),
        (_unescape(alias).strip() or None),
    )


def parse_links(body: str) -> list[WikiLink]:
    if "[[" not in body and "[\\[" not in body:
        return []
    code = _code_ranges(body)
    out: list[WikiLink] = []
    for m in _LINK.finditer(body, max(0, body.find("[") - 1)):
        if _in(code, m.start()):
            continue
        target, heading, alias = _split_inner(m.group(2))
        if target:
            out.append(WikiLink(target, heading, alias, m.start(), m.end()))
    return out


def rename_links(body: str, old_title: str, new_title: str) -> tuple[str, int]:
    """Point every link to ``old_title`` at ``new_title``, keeping headings and aliases."""
    old = title_key(old_title)
    count = 0

    def repl(m: re.Match[str]) -> str:
        nonlocal count
        target, heading, alias = _split_inner(m.group(2))
        if title_key(target) != old:
            return m.group(0)
        count += 1
        # inside a table cell the alias separator is written \| and must stay so
        escaped = m.group(1).startswith("\\") or _ESC_PIPE in m.group(2)
        inner = (
            new_title
            + (f"#{heading}" if heading else "")
            + ((_ESC_PIPE if escaped else "|") + alias if alias else "")
        )
        return f"{m.group(1)}{inner}{m.group(3)}"

    code = _code_ranges(body)
    parts: list[str] = []
    last = 0
    for m in _LINK.finditer(body):
        parts.append(body[last : m.start()])
        parts.append(m.group(0) if _in(code, m.start()) else repl(m))
        last = m.end()
    parts.append(body[last:])
    return "".join(parts), count


def retarget_links(
    body: str,
    resolve: Callable[[str], str | None],
    label: Callable[[str], str] | None = None,
) -> str:
    """Point links at other names: ``resolve(target)`` is the new target text, or None to keep it.

    The link keeps showing what it showed (the old target becomes the alias; ``label`` can give
    a shorter text for it, e.g. a path link shown as its file name) and a heading stays.
    Inside a table row the alias separator is written ``\\|``.
    """
    code = _code_ranges(body)
    parts: list[str] = []
    last = 0
    for m in _LINK.finditer(body):
        parts.append(body[last : m.start()])
        last = m.end()
        target, heading, alias = _split_inner(m.group(2))
        new = resolve(target) if target and not _in(code, m.start()) else None
        if new is None or new == target:
            parts.append(m.group(0))
            continue
        shown = alias or (label(target) if label else target)
        line = body[body.rfind("\n", 0, m.start()) + 1 : m.start()]
        in_table = _ESC_PIPE in m.group(2) or line.lstrip().startswith("|")
        sep = _ESC_PIPE if in_table else "|"
        inner = new + (f"#{heading}" if heading else "")
        if title_key(shown) != title_key(new):
            inner += sep + shown
        parts.append(f"{m.group(1)}{inner}{m.group(3)}")
    parts.append(body[last:])
    return "".join(parts)


def _mention_pattern(title: str, flags: int = re.IGNORECASE) -> re.Pattern[str]:
    """The title as whole words, not inside brackets. "Not after a letter or bracket" is checked
    behind the first word instead of before it: the pattern then starts with plain text, which the
    regex engine finds several times faster."""
    first, *rest = [re.escape(w) for w in title.split()]
    more = "".join(rf"\s+{w}" for w in rest)
    return re.compile(rf"{first}(?<![\w\[]{first}){more}(?![\w\]])", flags)


def mention_finder(title: str) -> Callable[[str], list[tuple[int, int]]]:
    """For one title: a function that finds the plain-text mentions of it in a text that are not
    already links (nor in code). Made once per title, because it may run over thousands of notes."""
    if len(title.strip()) < 3:
        return lambda body: []
    pattern = _mention_pattern(title)
    plain = _mention_pattern(title.lower(), 0) if title.isascii() else None

    def find(body: str) -> list[tuple[int, int]]:
        if plain is not None and body.isascii():  # lower() keeps every position; no case rules
            found = [m.span() for m in plain.finditer(body.lower())]
        else:
            found = [m.span() for m in pattern.finditer(body)]
        if not found:
            return []
        blocked = _code_ranges(body) + [(lk.start, lk.end) for lk in parse_links(body)]
        return [f for f in found if not _in(blocked, f[0])] if blocked else found

    return find


def unlinked_mentions(body: str, title: str) -> list[tuple[int, int]]:
    """Plain-text mentions of ``title`` that are not already links (nor in code)."""
    return mention_finder(title)(body)


def link_first_mention(body: str, title: str) -> str | None:
    """Turn the first unlinked mention of ``title`` into ``[[title]]`` (alias keeps the text)."""
    spans = unlinked_mentions(body, title)
    if not spans:
        return None
    a, b = spans[0]
    shown = body[a:b]
    link = f"[[{title}]]" if shown == title else f"[[{title}|{shown}]]"
    return body[:a] + link + body[b:]


def snippet(body: str, start: int, end: int, width: int = 70) -> str:
    """A short, single-line excerpt around a match, for backlink lists."""
    a, b = max(0, start - width), min(len(body), end + width)
    text = " ".join(body[a:b].split())
    return ("…" if a > 0 else "") + text + ("…" if b < len(body) else "")


def headings(body: str) -> list[tuple[int, str]]:
    """Markdown headings (level, text) outside code blocks, for the outline."""
    code = _code_ranges(body)
    out = []
    for m in re.finditer(r"^(#{1,6})\s+(.+?)\s*#*\s*$", body, re.MULTILINE):
        if not _in(code, m.start()):
            out.append((len(m.group(1)), _unescape(m.group(2))))
    return out


TEMPLATE_VARS = ("date", "time", "weekday", "title")


def render_template(body: str, values: dict[str, str]) -> str:
    """Fill {{date}}, {{time}}, {{weekday}}, {{title}}; other braces stay as written."""
    return re.sub(
        r"\{\{\s*(\w+)\s*\}\}", lambda m: values.get(m.group(1).lower(), m.group(0)), body
    )
