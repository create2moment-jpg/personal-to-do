"""Obsidian-style [[wikilinks]] between notes: parsing, renaming, mentions.

Supported forms: ``[[Title]]``, ``[[Title|shown text]]``, ``[[Title#Heading]]``.
The editor stores Markdown and may escape brackets (``\\[\\[Title\\]\\]``), so
both spellings are recognised and preserved. Links inside code spans and fenced
code blocks are ignored, as in Obsidian.
"""

from __future__ import annotations

import re
from bisect import bisect_right
from collections.abc import Callable
from dataclasses import dataclass

from ppos.domain.blanks import fill_blanks, parse_blanks
from ppos.domain.md_links import stored_ranges, without_stored
from ppos.domain.text_format import tag_ranges, words_of_start, words_only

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


def code_ranges(body: str) -> list[tuple[int, int]]:
    if "`" not in body and "~~~" not in body:
        return []  # most notes: no need to run both patterns over the text
    ranges = [(m.start(), m.end()) for m in _FENCE.finditer(body)]
    ranges += [(m.start(), m.end()) for m in _CODE_SPAN.finditer(body)]
    return ranges


def _in(ranges: list[tuple[int, int]], pos: int) -> bool:
    return any(a <= pos < b for a, b in ranges)


def _inside(ranges: list[tuple[int, int]]) -> Callable[[int], bool]:
    """``_in`` for many positions in one text: each is looked up by its place among the ranges,
    not compared with every one of them (a long note can have hundreds of both)."""
    starts: list[int] = []
    ends: list[int] = []
    for a, b in sorted(ranges):
        if ends and a <= ends[-1]:
            ends[-1] = max(ends[-1], b)
        else:
            starts.append(a)
            ends.append(b)

    def inside(pos: int) -> bool:
        at = bisect_right(starts, pos)
        return at > 0 and pos < ends[at - 1]

    return inside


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
    in_code = _inside(code_ranges(body))
    out: list[WikiLink] = []
    for m in _LINK.finditer(body, max(0, body.find("[") - 1)):
        if in_code(m.start()):
            continue
        target, heading, alias = _split_inner(m.group(2))
        if target:
            out.append(WikiLink(target, heading, alias, m.start(), m.end()))
    return out


def rename_board_links(body: str, old_title: str, new_title: str) -> tuple[str, int]:
    """``[[board:Old]]`` links follow a board's new name, as does a text that said the old one."""
    return rename_links(
        body, f"board:{old_title}", f"board:{new_title}", shown=(old_title, new_title)
    )


def rename_links(
    body: str, old_title: str, new_title: str, shown: tuple[str, str] | None = None
) -> tuple[str, int]:
    """Point every link to ``old_title`` at ``new_title``, keeping headings and aliases."""
    old = title_key(old_title)
    count = 0

    def repl(m: re.Match[str]) -> str:
        nonlocal count
        target, heading, alias = _split_inner(m.group(2))
        if title_key(target) != old:
            return m.group(0)
        count += 1
        if shown and alias and title_key(alias) == title_key(shown[0]):
            alias = shown[1]
        # inside a table cell the alias separator is written \| and must stay so
        escaped = m.group(1).startswith("\\") or _ESC_PIPE in m.group(2)
        inner = (
            new_title
            + (f"#{heading}" if heading else "")
            + ((_ESC_PIPE if escaped else "|") + alias if alias else "")
        )
        return f"{m.group(1)}{inner}{m.group(3)}"

    # indented blocks and a fence left open are code too
    code = code_ranges(body) + _template_code(body)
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
    code = code_ranges(body)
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
        blocked = code_ranges(body) + tag_ranges(body)
        blocked += [(lk.start, lk.end) for lk in parse_links(body)]
        if not blocked:
            return found
        inside = _inside(blocked)
        return [f for f in found if not inside(f[0])]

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


# how far around an excerpt links to files are looked for: longer than such a link is
_AROUND = 1500


def snippet(body: str, start: int, end: int, width: int = 70) -> str:
    """A short, single-line excerpt around a match, for backlink lists."""
    a, b = max(0, start - width), min(len(body), end + width)
    first, last = a, b
    begin = max(0, a - _AROUND)
    begin -= begin > 0 and body[begin - 1] == "\\"  # not between a backslash and its bracket
    near = body[begin : b + _AROUND]
    stored = [(begin + x, begin + y) for x, y in stored_ranges(near)]
    for x, y in [*tag_ranges(body), *stored]:  # never half a tag or half of a file's address
        first = y if x < a < y else first
        last = x if x < b < y else last
    text = " ".join(words_of_start(without_stored(body[first:last])).split())
    return ("…" if a > 0 else "") + text + ("…" if b < len(body) else "")


def headings_at(body: str) -> list[tuple[int, int, str]]:
    """Markdown headings (position, level, text) outside code blocks."""
    code = code_ranges(body)
    found = [
        (m.start(), len(m.group(1)), _unescape(words_only(m.group(2)).strip()))
        for m in re.finditer(r"^(#{1,6})\s+(.+?)\s*#*\s*$", body, re.MULTILINE)
        if not _in(code, m.start())
    ]
    under = [h for h in _underlined(body) if not _in(code, h[0])]
    return sorted(found + under) if under else found


_UNDERLINE = re.compile(r"^ {0,3}(=+|-+)[ \t]*\r?$", re.MULTILINE)
_YAML = re.compile(
    r"\A\ufeff?---[ \t]*\r?\n.*?\r?\n(?:---|\.\.\.)[ \t]*\r?$", re.DOTALL | re.MULTILINE
)
# a line that goes on in a list, a quote or a table: a line of dashes under it is no underline
_INSIDE = re.compile(r" {0,3}(?:>|\||[-*+][ \t]|\d{1,9}[.)][ \t])")
# a block of its own: a paragraph can begin right after it
_ALONE = re.compile(r" {0,3}(?:#{1,6}(?:\s|$)|```|~~~|<|(?:[-*_][ \t]*){3,}$|=+[ \t]*$)")


def _underlined(body: str) -> list[tuple[int, int, str]]:
    """Headings written as text with a line of ``===`` or ``---`` under it."""
    yaml = _YAML.match(body)
    out = []
    for m in _UNDERLINE.finditer(body, yaml.end() if yaml else 0):
        lines: list[str] = []
        start = m.start()
        while start > 0:
            at = body.rfind("\n", 0, start - 1) + 1
            line = body[at : start - 1].rstrip("\r")
            if not line.strip() or _ALONE.match(line) or (yaml and at < yaml.end()):
                break
            if _INSIDE.match(line):
                lines = []
                break
            lines.insert(0, line)
            start = at
        if lines and not lines[0].startswith(("    ", "\t")):
            text = " ".join(x.strip() for x in lines)
            out.append((start, 1 if m.group(1)[0] == "=" else 2, _unescape(words_only(text))))
    return out


def headings(body: str) -> list[tuple[int, str]]:
    """Markdown headings (level, text) outside code blocks, for the outline."""
    return [(level, text) for _at, level, text in headings_at(body)]


def heading_key(heading: str) -> str:
    """Headings match as the app follows them: letters and digits, in any case."""
    return " ".join(re.findall(r"[^\W_]+", heading.lower()))


def linkable(name: str) -> bool:
    """Can a [[link]] name this title or heading as it is?"""
    return bool(name.strip()) and not re.search(r"[\[\]|#\n\\]", name)


def move_heading_links(
    body: str, old_title: str, moved: set[str], new_title: str
) -> tuple[str, int]:
    """``[[Old#Heading]]`` becomes ``[[New#Heading]]`` for the headings that moved (their
    ``heading_key``); links to the note itself, or to its other headings, stay."""
    old, count = title_key(old_title), 0
    code = code_ranges(body)
    out: list[str] = []
    last = 0
    for m in _LINK.finditer(body):
        target, heading, alias = _split_inner(m.group(2))
        if title_key(target) != old or not heading or heading_key(heading) not in moved:
            continue
        if _in(code, m.start()):
            continue
        escaped = m.group(1).startswith("\\") or _ESC_PIPE in m.group(2)
        inner = f"{new_title}#{heading}" + (
            (_ESC_PIPE if escaped else "|") + alias if alias else ""
        )
        out += [body[last : m.start()], m.group(1), inner, m.group(3)]
        last, count = m.end(), count + 1
    return "".join([*out, body[last:]]), count


TEMPLATE_VARS = ("date", "time", "weekday", "title")


_QUOTE = re.compile(r"^(?:[ \t]{0,3}>[ \t]?)*")
_ITEM = re.compile(r"[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+")
_OPENING = re.compile(r"[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})(.*)$")
_SPAN = re.compile(r"(?<![`\\])(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])+?(?<!`)\1(?!`)")


def _template_code(body: str) -> list[tuple[int, int]]:
    """Where a template is code: fenced and indented blocks (in quotes and lists too) and code
    spans. Its ``{{…}}`` are part of the code."""
    ranges: list[tuple[int, int]] = []
    outside = list(body)  # the text with the blocks blanked, for the spans
    fence, indented, in_list, blank, at = "", False, False, True, 0
    for line in body.splitlines(keepends=True):
        text = _QUOTE.sub("", line.rstrip("\r\n"))
        code = bool(fence)
        if fence:
            closing = text.strip()
            if closing.startswith(fence) and not closing.strip(fence[0]):
                fence = ""
        elif (m := _OPENING.match(text)) and not (m[1][0] == "`" and "`" in m[2]):
            fence, code = m[1], True
        elif text.startswith(("    ", "\t")) and (blank or indented) and not in_list:
            code = True
        indented = code and not fence
        if _ITEM.match(text):
            in_list = True
        elif text and not text[0].isspace() and (blank or line.startswith(">")):
            in_list = False
        blank = not text.strip()
        if code:
            ranges.append((at, at + len(line)))
            outside[at : at + len(line)] = [c if c == "\n" else " " for c in line]
        at += len(line)
    return ranges + [m.span() for m in _SPAN.finditer("".join(outside))]


def render_template(body: str, values: dict[str, str]) -> str:
    """Fill {{date}}, {{time}}, {{weekday}}, {{title}}; other braces, and any in code, stay."""
    code = _template_code(body)
    return re.sub(
        r"\{\{\s*(\w+)\s*\}\}",
        lambda m: m[0] if _in(code, m.start()) else values.get(m[1].lower(), m[0]),
        body,
    )


def fill_outside_code(body: str, values: dict[str, str]) -> str:
    """The answers put into the blanks ({{who}}, {{who=default}}, {{env:a|b}}) outside code;
    one left empty takes its default or first choice, else stays as written."""
    code = sorted(_template_code(body))
    outside, at = [], 0
    for a, b in code:
        outside.append(body[at:a])
        at = max(at, b)
    outside.append(body[at:])
    given = {
        b.name: values.get(b.name) or b.default or (b.options[0] if b.options else "")
        for b in parse_blanks("\n".join(outside))
    }
    out, at = [], 0
    for a, b in code:
        if a < at:  # inside one already taken
            continue
        out += [fill_blanks(body[at:a], given), body[a:b]]
        at = b
    out.append(fill_blanks(body[at:], given))
    return "".join(out)
