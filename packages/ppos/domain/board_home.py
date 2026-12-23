"""The boards home: a board drawn small, without any of its words.

A sketch is made from the items when asked for and kept only in memory, so a locked board leaves
nothing behind on disk or in the database. It says where things stand and what colour they are;
of a text only about how long it is (grey lines in the picture)."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

from ppos.domain.boards import BoardItem

MAX_SKETCHED = 400  # more cannot be told apart in a small picture
_MAX_POINTS = 40


def _points(text: str) -> str:
    pts = text.split(" ")
    step = max(1, -(-len(pts) // _MAX_POINTS))
    return " ".join(pts[::step] + ([pts[-1]] if step > 1 else []))


def _end(item: BoardItem, end: str, on: dict[str, BoardItem]) -> tuple[float, float] | None:
    at = on.get((item.from_id if end == "from" else item.to_id) or "")
    if at is not None:
        return at.x + at.w / 2, at.y + at.h / 2
    loose = item.style.get(f"{end}At")
    if isinstance(loose, list) and len(loose) == 2:
        return item.x + float(loose[0]), item.y + float(loose[1])
    return None


def sketch(items: Iterable[BoardItem]) -> list[dict[str, Any]]:
    """What to draw, back to front: arrows first, then frames, then the rest by height."""
    everything = [i for i in items if i.kind != "comment"]
    on = {i.id: i for i in everything if i.kind != "connector"}
    out: list[dict[str, Any]] = []
    order = {"frame": 0, "connector": 1}
    for i in sorted(everything, key=lambda i: (order.get(i.kind, 2), i.z))[:MAX_SKETCHED]:
        if i.kind == "connector":
            a, b = _end(i, "from", on), _end(i, "to", on)
            if a and b:
                out.append({"k": "line", "p": [round(v, 1) for v in (*a, *b)]})
            continue
        one: dict[str, Any] = {
            "k": i.kind,
            "x": round(i.x, 1),
            "y": round(i.y, 1),
            "w": round(i.w, 1),
            "h": round(i.h, 1),
            "c": i.color,
        }
        if i.kind == "shape":
            one["s"] = str(i.style.get("shape", "rect"))
        if i.kind == "drawing":
            one["d"] = _points(i.text)
            one["vw"] = i.style.get("vw") or i.w
            one["vh"] = i.style.get("vh") or i.h
        elif i.text and i.kind != "image":
            one["n"] = min(4, 1 + len(i.text) // 18)
        out.append(one)
    return out
