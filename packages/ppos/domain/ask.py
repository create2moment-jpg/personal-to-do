"""Ask and prepare (B-140): what a small local model may write, read line by line.

Two plain forms. While looking: ``LOOK <what> <words>`` lines, or ``ANSWER`` and the answer.
Preparing steps: ``DAY T3 tue | why``, ``TASK words | day | P2``, ``TASK P4``, ``NOTE title``
followed by ``- `` lines. Anything else is ignored: there is no form that changes or deletes."""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, timedelta

LOOKUPS = ("search", "tasks", "note", "board", "meetings", "week", "points", "marks")
MAX_PER_ROUND = 2
MAX_STEPS = 12
_DAY_NAMES = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
_MARKUP = re.compile(r"^[\s>*•\-`]*(?:\d+[.)]\s+)?[*`]*")
_LOOK = re.compile(r"^LOOK\b:?\s*[<\[]?([a-z]+)\b[>\]]?:?\s*(.*)$", re.I)
_ANSWER = re.compile(r"^ANSWER\b:?\s*(.*)$", re.I)
_CITE = re.compile(r"\[\d{1,2}\]")


@dataclass(frozen=True)
class Look:
    what: str
    words: str = ""


def _clean(line: str) -> str:
    return _MARKUP.sub("", line).rstrip(" `*")


def parse_turn(text: str) -> tuple[list[Look], str | None]:
    """(lookups asked for, answer). Both empty: the model's reply could not be read."""
    looks: list[Look] = []
    lines = text.strip().splitlines()
    for i, raw in enumerate(lines):
        line = _clean(raw)
        if m := _ANSWER.match(line):
            rest = "\n".join([m[1], *lines[i + 1 :]]).strip()
            return ([], rest) if rest else (looks[:MAX_PER_ROUND], None)
        if (m := _LOOK.match(line)) and m[1].lower() in LOOKUPS:
            look = Look(m[1].lower(), m[2].strip().strip("\"'<>[]").strip()[:120])
            if look not in looks:
                looks.append(look)
    if looks:
        return looks[:MAX_PER_ROUND], None
    # small models forget the word ANSWER: a reply that cites its sources is one
    return [], text.strip() if _CITE.search(text) else None


def parse_day(word: str, today: date) -> date | None:
    """ "tue", "Tuesday", "tomorrow", "2026-11-24": the coming one, today included."""
    w = word.strip().lower().rstrip(".")
    if w == "today":
        return today
    if w == "tomorrow":
        return today + timedelta(days=1)
    for i, name in enumerate(_DAY_NAMES):
        if w in (name, name[:3]):
            return today + timedelta(days=(i - today.weekday()) % 7)
    try:
        return date.fromisoformat(w)
    except ValueError:
        return None


@dataclass
class Written:
    """One step as the model wrote it; ``ref`` is the number of a thing it was shown."""

    kind: str  # day | task | note
    title: str = ""
    ref: str = ""  # "T3" (a task to plan), "P4" (an open checklist line)
    day: str = ""
    priority: int | None = None
    why: str = ""
    body: list[str] = field(default_factory=list)


def parse_steps(text: str, refs: Iterable[str]) -> tuple[list[Written], int]:
    """The steps of a reply, and how many lines that looked like steps could not be used."""
    known = set(refs)
    out: list[Written] = []
    dropped = 0
    note: Written | None = None
    for raw in text.splitlines():
        bullet = note is not None and raw.strip().startswith(("-", "*", "•"))
        if bullet and not re.match(r"^\W*(?:DAY|TASK|NOTE)\b", raw.strip(), re.I):
            assert note is not None
            note.body.append(raw.strip().lstrip("-*• ").strip()[:400])
            continue
        line = _clean(raw)
        head = re.match(r"^(DAY|TASK|NOTE)\b:?\s*(.*)$", line)
        if not head:
            continue
        note = None
        kind, rest = head[1], head[2].strip()
        parts = [p.strip() for p in rest.split("|")]
        if kind == "DAY":
            m = re.match(r"^\[?(T\d+)\]?[\s:=]+(\S+)", parts[0], re.I)
            if not m or m[1].upper() not in known or any(s.ref == m[1].upper() for s in out):
                dropped += 1
                continue
            why = parts[1][:200] if len(parts) > 1 else ""
            out.append(Written("day", ref=m[1].upper(), day=m[2], why=why))
        elif kind == "TASK":
            step = Written("task")
            if m := re.match(r"^\[?(P\d+)\]?$", parts[0], re.I):
                if m[1].upper() not in known or any(s.ref == m[1].upper() for s in out):
                    dropped += 1
                    continue
                step.ref = m[1].upper()
            else:
                step.title = parts[0].strip("\"'").strip()[:200]
                if not step.title or step.title in ("-", "words"):
                    dropped += 1
                    continue
            for part in parts[1:]:
                if m := re.fullmatch(r"P([1-4])", part, re.I):
                    step.priority = int(m[1])
                elif part and part != "-":
                    step.day = part
            out.append(step)
        else:
            title = parts[0].strip("\"'").strip()[:200]
            if not title:
                dropped += 1
                continue
            note = Written("note", title=title)
            out.append(note)
    return out[:MAX_STEPS], dropped + max(0, len(out) - MAX_STEPS)
