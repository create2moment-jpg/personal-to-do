"""Import from Miro (R-029): CSV exports, board/item JSON, and .rtb backups when readable.

Miro's .rtb backup is a private format that only Miro restores. Some backups
are zip archives with JSON inside; when that JSON has recognisable items they
are imported, otherwise the caller gets a clear message suggesting CSV.
Everything here is pure: bytes in, board item dicts out.
"""

from __future__ import annotations

import csv
import html
import io
import json
import re
import zipfile
from dataclasses import dataclass, field
from typing import Any

from ppos.shared.errors import ValidationError

MAX_ITEMS = 5000
MAX_ZIP_JSON = 50 * 1024 * 1024
GRID_COLS = 6

# Miro fill colours → our palette names
_COLORS = {
    "light_yellow": "yellow",
    "yellow": "yellow",
    "orange": "orange",
    "light_orange": "orange",
    "red": "red",
    "light_pink": "pink",
    "pink": "pink",
    "violet": "purple",
    "dark_blue": "blue",
    "light_blue": "blue",
    "blue": "blue",
    "cyan": "blue",
    "light_green": "green",
    "green": "green",
    "dark_green": "green",
    "gray": "gray",
    "light_gray": "gray",
    "black": "gray",
    "white": "white",
}
_SHAPES = {"circle": "ellipse", "ellipse": "ellipse", "rhombus": "diamond", "diamond": "diamond"}
_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")


@dataclass
class Imported:
    title: str
    items: list[dict[str, Any]] = field(default_factory=list)
    skipped: int = 0  # things we saw but could not bring over (images, embeds…)
    source: str = ""


def plain(text: Any) -> str:
    """Miro stores rich text as HTML: keep the words and line breaks."""
    s = str(text or "")
    s = re.sub(r"(?i)<br\s*/?>|</p>|</li>|</div>", "\n", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    return "\n".join(line.strip() for line in s.splitlines()).strip()[:10_000]


def _color(style: dict[str, Any] | None, default: str) -> str:
    raw = str((style or {}).get("fillColor") or (style or {}).get("backgroundColor") or "")
    if _HEX.match(raw):
        return raw.lower()
    return _COLORS.get(raw.lower(), default)


def _num(v: Any, default: float = 0.0) -> float:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    return f if abs(f) < 1_000_000 else default


def _delimiter(text: str) -> str:
    """Excel in many European locales saves CSV with semicolons (or tabs): look at the header."""
    first = text.split("\n", 1)[0]
    try:
        return csv.Sniffer().sniff(first, delimiters=",;\t").delimiter
    except csv.Error:
        return ","


def from_csv(data: bytes, title: str) -> Imported:
    """Miro's "Export to CSV" of stickies or cards: one sticky per row, laid out in a grid."""
    text = data.decode("utf-8-sig", errors="replace")
    rows = [
        r
        for r in csv.reader(io.StringIO(text), delimiter=_delimiter(text))
        if any(c.strip() for c in r)
    ]
    if not rows:
        raise ValidationError("the CSV file is empty")
    header = [h.strip().lower() for h in rows[0]]
    col = next(
        (header.index(k) for k in ("content", "text", "title", "sticky", "card") if k in header),
        None,
    )
    body = rows[1:] if col is not None else rows
    col = col or 0
    tag_col = next((header.index(k) for k in ("tags", "tag") if k in header), None)
    out = Imported(title, source="Miro CSV")
    for i, r in enumerate(body[:MAX_ITEMS]):
        words = plain(r[col] if col < len(r) else "")
        if tag_col is not None and tag_col < len(r) and r[tag_col].strip():
            words += "\n" + " ".join(
                f"#{t.strip()}" for t in re.split(r"[,;]", r[tag_col]) if t.strip()
            )
        if not words:
            continue
        out.items.append(
            {
                "kind": "sticky",
                "x": (i % GRID_COLS) * 200.0,
                "y": (i // GRID_COLS) * 160.0,
                "w": 180.0,
                "h": 140.0,
                "text": words,
                "color": "yellow",
            }
        )
    return out


def _items_from_api(raw: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], int]:
    """Miro REST API v2 items: positions are centres; children are relative to their frame."""
    by_id = {str(i.get("id")): i for i in raw if isinstance(i, dict)}
    top_left: dict[str, tuple[float, float]] = {}

    def box(i: dict[str, Any]) -> tuple[float, float, float, float]:
        iid = str(i.get("id"))
        geo, pos = i.get("geometry") or {}, i.get("position") or {}
        w, h = _num(geo.get("width"), 200), _num(geo.get("height"), _num(geo.get("width"), 200))
        cx, cy = _num(pos.get("x")), _num(pos.get("y"))
        parent = str((i.get("parent") or {}).get("id") or "")
        if parent and parent in by_id and parent != iid:
            px, py = top_left.get(parent) or box(by_id[parent])[:2]
            cx, cy = px + cx, py + cy  # relative to the frame's top-left
        x, y = cx - w / 2, cy - h / 2
        top_left[iid] = (x, y)
        return x, y, w, h

    items: list[dict[str, Any]] = []
    skipped = 0
    ids: dict[str, str] = {}
    for i in raw:
        if not isinstance(i, dict):
            continue
        kind, data, style = str(i.get("type") or ""), i.get("data") or {}, i.get("style") or {}
        if kind == "connector":
            continue
        x, y, w, h = box(i)
        base = {"x": x, "y": y, "w": max(w, 20), "h": max(h, 20), "_src": str(i.get("id"))}
        if kind == "sticky_note":
            items.append(
                base
                | {
                    "kind": "sticky",
                    "text": plain(data.get("content")),
                    "color": _color(style, "yellow"),
                }
            )
        elif kind == "frame":
            items.append(
                base
                | {
                    "kind": "frame",
                    "text": plain(data.get("title")) or "Frame",
                    "color": _color(style, "gray"),
                }
            )
        elif kind == "shape":
            items.append(
                base
                | {
                    "kind": "shape",
                    "text": plain(data.get("content")),
                    "color": _color(style, "white"),
                    "style": {"shape": _SHAPES.get(str(data.get("shape", "")).lower(), "rect")},
                }
            )
        elif kind == "text":
            items.append(base | {"kind": "text", "text": plain(data.get("content"))})
        elif kind in ("card", "app_card"):
            words = plain(data.get("title")) + (
                "\n" + plain(data.get("description")) if data.get("description") else ""
            )
            items.append(base | {"kind": "sticky", "text": words.strip(), "color": "white"})
        else:
            skipped += 1  # images, embeds, documents, mind-map nodes…
        if items and items[-1].get("_src") == str(i.get("id")):
            ids[str(i.get("id"))] = str(len(items) - 1)
    for i in raw:
        if not isinstance(i, dict) or i.get("type") != "connector":
            continue
        a = str((i.get("startItem") or {}).get("id") or "")
        b = str((i.get("endItem") or {}).get("id") or "")
        if a in ids and b in ids and a != b:
            caption = " ".join(
                plain(c.get("content")) for c in (i.get("captions") or []) if isinstance(c, dict)
            )
            items.append(
                {
                    "kind": "connector",
                    "_from": ids[a],
                    "_to": ids[b],
                    "text": caption.strip(),
                    "style": {"end": "arrow"},
                }
            )
        else:
            skipped += 1
    return items, skipped


def _find_item_lists(obj: Any, depth: int = 0) -> list[list[dict[str, Any]]]:
    """Lists of dicts that look like Miro items (have a "type" and a "position")."""
    found: list[list[dict[str, Any]]] = []
    if depth > 6:
        return found
    if isinstance(obj, list):
        dicts = [x for x in obj if isinstance(x, dict)]
        if dicts and sum(
            1 for d in dicts if "type" in d and ("position" in d or d.get("type") == "connector")
        ) >= max(1, len(dicts) // 2):
            found.append(dicts)
        else:
            for x in obj[:2000]:
                found += _find_item_lists(x, depth + 1)
    elif isinstance(obj, dict):
        for v in obj.values():
            found += _find_item_lists(v, depth + 1)
    return found


def from_json(data: bytes, title: str) -> Imported:
    try:
        obj = json.loads(data.decode("utf-8-sig"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise ValidationError("this is not a readable Miro JSON file") from exc
    lists = _find_item_lists(obj)
    if not lists:
        raise ValidationError("no Miro board items found in this JSON")
    raw = max(lists, key=len)[:MAX_ITEMS]
    name = title
    if isinstance(obj, dict) and isinstance(obj.get("name"), str):
        name = obj["name"]
    items, skipped = _items_from_api(raw)
    return Imported(name[:200] or title, items, skipped, "Miro JSON")


def from_rtb(data: bytes, title: str) -> Imported:
    """Best effort: some .rtb backups are zips with JSON inside; Miro does not document it."""
    hint = (
        "This Miro backup (.rtb) can't be read outside Miro. In Miro, select the stickies and "
        "use Export to CSV, then import that CSV here."
    )
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as exc:
        raise ValidationError(hint) from exc
    for info in z.infolist():
        if not info.filename.lower().endswith(".json") or info.file_size > MAX_ZIP_JSON:
            continue
        try:
            got = from_json(z.read(info), title)
        except ValidationError:
            continue
        if got.items:
            got.source = "Miro backup (.rtb)"
            return got
    raise ValidationError(hint)


def parse(filename: str, data: bytes) -> Imported:
    name = filename.rsplit("/", 1)[-1]
    title = re.sub(r"\.(rtb|csv|json|zip)$", "", name, flags=re.I).strip() or "Imported board"
    low = name.lower()
    if low.endswith(".csv"):
        return from_csv(data, title)
    if low.endswith(".json"):
        return from_json(data, title)
    if low.endswith((".rtb", ".zip")) or data.startswith(b"PK\x03\x04"):
        return from_rtb(data, title)
    raise ValidationError("import a Miro CSV export, a Miro JSON file, or a .rtb backup")
