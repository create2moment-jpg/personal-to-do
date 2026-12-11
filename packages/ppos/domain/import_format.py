"""The ppos-import file format: a small JSON Schema checker and the value parsers it needs.

Only the part of JSON Schema that ``schemas/import.v1.json`` uses is supported (type, const, enum,
required, properties, additionalProperties, items, minItems, maxItems, minLength, maxLength,
minimum, maximum, pattern, local ``$ref``). ``x-error`` in a schema node is the wording used when
its value is wrong ("is not a YYYY-MM-DD date"). No dependency is needed.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any

from ppos.domain.capture import parse_capture
from ppos.domain.repeat import normalize_rule, to_rule
from ppos.shared.errors import ValidationError

SECTIONS = ("projects", "people", "tasks", "notes", "meetings")


@dataclass(frozen=True)
class Problem:
    path: str
    message: str

    def __str__(self) -> str:
        return f"{self.path}: {self.message}" if self.path else self.message


def _path(parent: str, key: str | int) -> str:
    if isinstance(key, int):
        return f"{parent}[{key}]"
    return f"{parent}.{key}" if parent else key


def _short(value: Any) -> str:
    text = json.dumps(value, ensure_ascii=False)
    return text if len(text) <= 50 else text[:47] + '..."'


def _is(value: Any, kind: str) -> bool:
    if kind == "string":
        return isinstance(value, str)
    if kind == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if kind == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if kind == "boolean":
        return isinstance(value, bool)
    if kind == "array":
        return isinstance(value, list)
    if kind == "object":
        return isinstance(value, dict)
    return False


def validate(schema: dict[str, Any], doc: Any) -> list[Problem]:
    """Every way ``doc`` breaks ``schema``, each with the path to it (``tasks[3].due_date``)."""
    out: list[Problem] = []
    _check(schema, schema, doc, "", out)
    return out


def _resolve(root: dict[str, Any], node: dict[str, Any]) -> dict[str, Any]:
    ref = node.get("$ref")
    if ref is None:
        return node
    target: Any = root
    for part in ref.removeprefix("#/").split("/"):
        target = target[part]
    return {**target, **{k: v for k, v in node.items() if k != "$ref"}}


def _check(
    root: dict[str, Any], node: dict[str, Any], value: Any, path: str, out: list[Problem]
) -> None:
    node = _resolve(root, node)
    custom = node.get("x-error")

    def bad(default: str) -> None:
        out.append(Problem(path, f"{_short(value)} {custom or default}"))

    if "const" in node and value != node["const"]:
        out.append(Problem(path, f"must be {_short(node['const'])} (got {_short(value)})"))
        return
    if "enum" in node and value not in node["enum"]:
        options = ", ".join(str(v) for v in node["enum"])
        bad(f"is not one of: {options}")
        return
    kind = node.get("type")
    if kind and not _is(value, kind):
        bad(f"is not {'an' if kind in ('integer', 'array', 'object') else 'a'} {kind}")
        return
    if isinstance(value, str):
        if len(value) < node.get("minLength", 0):
            out.append(Problem(path, "must not be empty"))
            return
        if len(value) > node.get("maxLength", 10**9):
            out.append(
                Problem(path, f"is too long ({len(value)} characters, max {node['maxLength']})")
            )
            return
        if "pattern" in node and not re.search(node["pattern"], value):
            bad("does not have the expected form")
            return
    elif _is(value, "number"):
        if "minimum" in node and value < node["minimum"]:
            bad(f"is below the minimum of {node['minimum']}")
        elif "maximum" in node and value > node["maximum"]:
            bad(f"is above the maximum of {node['maximum']}")
    elif isinstance(value, list):
        if len(value) < node.get("minItems", 0):
            out.append(Problem(path, f"needs at least {node['minItems']} items"))
        if len(value) > node.get("maxItems", 10**9):
            out.append(Problem(path, f"has too many items (max {node['maxItems']})"))
        if "items" in node:
            for i, item in enumerate(value):
                _check(root, node["items"], item, _path(path, i), out)
    elif isinstance(value, dict):
        props: dict[str, Any] = node.get("properties", {})
        for name in node.get("required", []):
            if name not in value:
                out.append(Problem(path, f'missing required property "{name}"'))
        for key, item in value.items():
            if key in props:
                _check(root, props[key], item, _path(path, key), out)
            elif node.get("additionalProperties") is False:
                allowed = ", ".join(props)
                out.append(Problem(_path(path, key), f"unknown property (allowed here: {allowed})"))


def parse_day(text: str) -> date | None:
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def parse_moment(text: str) -> datetime | None:
    """An ISO date-time with an offset, as an aware datetime (``None`` when it is not one)."""
    try:
        moment = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo is not None and moment.utcoffset() is not None else None


def repeat_rule(text: str) -> str | None:
    """A capture-style repeat ("every mon", "every 2 weeks from completion") as the stored rule,
    or ``None`` when the app cannot read all of it."""
    probe = " ".join(text.split())
    try:
        parsed = parse_capture(f"x {probe}", date(2026, 1, 5))
    except ValidationError:
        return None
    if parsed.recurrence is None or parsed.title != "x" or parsed.unparsed:
        return None
    rule = to_rule(parsed.recurrence) + (";FROM=COMPLETION" if parsed.from_completion else "")
    try:
        return normalize_rule(rule)
    except ValidationError:
        return None


def find_cycle(edges: dict[str, list[str]]) -> list[str] | None:
    """One dependency cycle in ``task -> tasks it waits for`` (the refs along it), if any."""
    state: dict[str, int] = {}  # 1 = on the current path, 2 = finished
    for start in edges:
        if state.get(start):
            continue
        stack: list[tuple[str, int]] = [(start, 0)]
        path: list[str] = []
        while stack:
            node, i = stack.pop()
            if i == 0:
                if state.get(node) == 2:
                    continue
                state[node] = 1
                path.append(node)
            nxt = edges.get(node, [])
            if i < len(nxt):
                stack.append((node, i + 1))
                child = nxt[i]
                if state.get(child) == 1:
                    return [*path[path.index(child) :], child]
                if not state.get(child):
                    stack.append((child, 0))
            else:
                state[node] = 2
                path.pop()
    return None


def day_at_noon(day: date, tz: Any) -> datetime:
    """Midday on ``day`` in ``tz``: a completion day stays that day in any time zone."""
    return datetime(day.year, day.month, day.day, 12, 0, tzinfo=tz)
