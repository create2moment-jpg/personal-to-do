"""Blanks in a command or a prompt: {{name}}, {{name=default}}, {{name:one|two}}.

The browser's copy of these rules is apps/web/src/lib/blanks.ts; tests/fixtures/blanks.json holds
both to them.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass

_BLANK = re.compile(r"\{\{([^{}\n]*)\}\}")
_INSIDE = re.compile(r"\s*([A-Za-z_][A-Za-z0-9_.-]{0,40})\s*(?:=(.*)|:([^|]*\|.*))?")


@dataclass(frozen=True)
class Blank:
    name: str
    default: str | None = None
    options: tuple[str, ...] = ()


def _read(m: re.Match[str]) -> Blank | None:
    inside = m.group(1)
    before = m.string[m.start() - 1 : m.start()]
    if before == "$" and inside[:1].isspace():  # ${{ github.ref }} belongs to the build system
        return None
    parts = _INSIDE.fullmatch(inside)
    if parts is None:
        return None
    name, default, choices = parts.groups()
    if default is not None:
        return Blank(name, default=default.strip())
    if choices is not None:
        return Blank(name, options=tuple(o.strip() for o in choices.split("|")))
    return Blank(name)


def parse_blanks(text: str) -> list[Blank]:
    """Each name once, in order; a default or choices written anywhere count."""
    found: dict[str, Blank] = {}
    for m in _BLANK.finditer(text):
        b = _read(m)
        if b is None:
            continue
        had = found.get(b.name)
        if had is None:
            found[b.name] = b
        else:
            found[b.name] = Blank(
                b.name,
                had.default if had.default is not None else b.default,
                had.options or b.options,
            )
    return list(found.values())


def fill_blanks(text: str, values: dict[str, str]) -> str:
    """Put the values in as they are. An empty one takes the default or first choice, else stays."""
    specs = {b.name: b for b in parse_blanks(text)}

    def put(m: re.Match[str]) -> str:
        b = _read(m)
        if b is None:
            return m.group(0)
        spec = specs[b.name]
        first = spec.options[0] if spec.options else ""
        return values.get(b.name) or spec.default or first or m.group(0)

    return _BLANK.sub(put, text)


_FENCE = re.compile(r"((?:[ \t]*>[ \t]?)*)([ \t]*)(`{3,}|~{3,})[ \t]*([^`]*)")
_QUOTE = re.compile(r"^[ \t]*>[ \t]?")
_NOT_COMMANDS = {"mermaid", "math"}


def code_blocks(markdown: str) -> Iterator[str]:
    """The text of each fenced code block (also in lists and quotes), diagrams and maths aside."""
    lines = markdown.split("\n")
    i = 0
    while i < len(lines):
        opening = _FENCE.fullmatch(lines[i].rstrip("\r"))
        i += 1
        if opening is None:
            continue
        quotes, indent, fence, info = opening.groups()
        closing = re.compile(rf"[ \t]*{fence[0]}{{{len(fence)},}}[ \t]*")
        body: list[str] = []
        while i < len(lines):
            line = lines[i].rstrip("\r")
            i += 1
            for _ in range(quotes.count(">")):
                line = _QUOTE.sub("", line, count=1)
            if closing.fullmatch(line):
                break
            cut = 0
            while cut < len(indent) and cut < len(line) and line[cut] in " \t":
                cut += 1
            body.append(line[cut:])
        language = info.split()[0].lower() if info.split() else ""
        if language not in _NOT_COMMANDS and "".join(body).strip():
            yield "\n".join(body)
