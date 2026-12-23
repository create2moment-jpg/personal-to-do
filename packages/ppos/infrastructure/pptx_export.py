"""A board as a PowerPoint file: real text, shapes, lines and tables (python-pptx, MIT).

The browser works out what stands where (the board's own geometry); this only writes it down, in the
light look, one 16:9 slide per entry. Nothing is read from or sent to the network.
"""

from __future__ import annotations

import base64
import io
import itertools
import math
import re
from collections.abc import Callable
from typing import Any

from lxml import etree
from PIL import Image
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.dml import MSO_LINE_DASH_STYLE
from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE, PP_ALIGN
from pptx.opc.constants import RELATIONSHIP_TYPE as RT
from pptx.oxml.ns import qn
from pptx.util import Emu

SLIDE_W, SLIDE_H = 12_192_000, 6_858_000  # 16:9
MARGIN = 274_320  # 0.3 in
TITLE_H = 731_520  # 0.8 in
MAX_SCALE = 19_050.0  # EMU per board pixel: a tiny board is not blown up past twice its size
INK = "1D1D22"
FONTS = {"sans": "Segoe UI", "serif": "Georgia", "mono": "Consolas", "hand": "Segoe Print"}
PITCH = {"sans": "34", "serif": "18", "mono": "49", "hand": "66"}  # the class to substitute by
TABLE_GRID = "{5940675A-B579-460E-94D1-54222C63F5DA}"  # "No Style, Table Grid"
GEOMETRY = {
    "rect": MSO_SHAPE.RECTANGLE,
    "round": MSO_SHAPE.ROUNDED_RECTANGLE,
    "ellipse": MSO_SHAPE.OVAL,
    "diamond": MSO_SHAPE.DIAMOND,
    "cylinder": MSO_SHAPE.CAN,
    "cloud": MSO_SHAPE.CLOUD,
    "document": MSO_SHAPE.FLOWCHART_DOCUMENT,
    "hexagon": MSO_SHAPE.HEXAGON,
    "parallelogram": MSO_SHAPE.PARALLELOGRAM,
    "triangle": MSO_SHAPE.ISOSCELES_TRIANGLE,
    "callout": MSO_SHAPE.RECTANGULAR_CALLOUT,
}
ALIGN = {"left": PP_ALIGN.LEFT, "center": PP_ALIGN.CENTER, "right": PP_ALIGN.RIGHT}
VALIGN = {"top": MSO_ANCHOR.TOP, "middle": MSO_ANCHOR.MIDDLE, "bottom": MSO_ANCHOR.BOTTOM}
# which connection point of a shape lies on the middle of each side
SITES = {
    "ellipse": {"top": 0, "left": 2, "bottom": 4, "right": 6},
    "rect": {"top": 0, "left": 1, "bottom": 2, "right": 3},
}
_BAD = re.compile(r"[^\t\n\x20-\ud7ff\ue000-\ufffd\U00010000-\U0010ffff]")  # XML cannot hold these

ImageReader = Callable[[str], bytes]


def _clean(text: str) -> str:
    return _BAD.sub("", text)


def _rgb(hex_colour: str) -> RGBColor:
    value = int(hex_colour.lstrip("#"), 16)
    return RGBColor(value >> 16, (value >> 8) & 255, value & 255)  # type: ignore[no-untyped-call]


class _Place:
    """Board coordinates to slide coordinates."""

    def __init__(self, box: dict[str, float], top: int) -> None:
        room_w, room_h = SLIDE_W - 2 * MARGIN, SLIDE_H - top - MARGIN
        w, h = max(box["w"], 1.0), max(box["h"], 1.0)
        self.k = min(room_w / w, room_h / h, MAX_SCALE)
        self.dx = MARGIN + (room_w - w * self.k) / 2 - box["x"] * self.k
        self.dy = top + (room_h - h * self.k) / 2 - box["y"] * self.k

    def x(self, v: float) -> Emu:
        return Emu(round(v * self.k + self.dx))

    def y(self, v: float) -> Emu:
        return Emu(round(v * self.k + self.dy))

    def n(self, v: float) -> Emu:
        return Emu(round(v * self.k))

    def pt(self, px: float) -> int:
        """A board text size as hundredths of a point, within what PowerPoint takes."""
        return max(100, min(400_000, round(px * self.k / 127)))


def _sub(parent: Any, tag: str, **attrs: str) -> Any:
    el = etree.SubElement(parent, qn(tag))
    for name, value in attrs.items():
        el.set(name, value)
    return el


def _plain(shape: Any) -> None:
    """Without the theme's style (it brings a shadow): line and fill are all said outright."""
    for style in shape._element.findall(qn("p:style")):
        shape._element.remove(style)


def _paint(shape: Any, fill: str | None, line: str | None, line_w: float, place: _Place) -> None:
    if fill:
        shape.fill.solid()
        shape.fill.fore_color.rgb = _rgb(fill)
    else:
        shape.fill.background()
    if line:
        shape.line.color.rgb = _rgb(line)
        shape.line.width = place.n(line_w)
    else:
        shape.line.fill.background()


def _bullet(p_pr: Any, para: dict[str, Any], size: float, place: _Place) -> None:
    mark = para.get("mark")
    level = min(int(para.get("indent") or 0) // 2, 8)
    step = place.n(size * 1.4)
    if not mark:
        _sub(p_pr, "a:buNone")
        return
    p_pr.set("marL", str(step * (level + 1)))
    p_pr.set("indent", str(-step))
    if mark == "number":
        digits = re.sub(r"\D", "", str(para.get("label") or "")) or "1"
        _sub(p_pr, "a:buAutoNum", type="arabicPeriod", startAt=str(max(1, int(digits[:4]))))
    else:
        char = "\u2022" if mark == "bullet" else ("\u2611" if para.get("done") else "\u2610")
        _sub(p_pr, "a:buChar", char=char)


def _write(frame: Any, text: dict[str, Any], place: _Place) -> None:
    """Paragraphs and runs into a text frame; PowerPoint wraps them itself."""
    frame.word_wrap = True
    frame.auto_size = MSO_AUTO_SIZE.NONE
    inset = place.n(float(text.get("inset", 0)))
    frame.margin_left = frame.margin_right = inset
    frame.margin_top = frame.margin_bottom = inset
    frame.vertical_anchor = VALIGN[text.get("valign", "top")]
    font = text.get("font") or "sans"
    size = float(text["size"])
    for n, para in enumerate(text["paras"]):
        p = frame.paragraphs[0] if n == 0 else frame.add_paragraph()
        p.alignment = ALIGN["left" if para.get("mark") else text.get("align", "left")]
        p.line_spacing = 1.05
        p_pr = p._p.get_or_add_pPr()
        if text.get("rtl"):
            p_pr.set("rtl", "1")
        _bullet(p_pr, para, size, place)
        for run in para["runs"] or [{"t": ""}]:
            r = p.add_run()
            r.text = _clean(run["t"])
            f = r.font
            f.size = Emu(place.pt(size) * 127)
            f.bold = bool(run.get("b") or text.get("bold"))
            f.italic = bool(run.get("i"))
            f.underline = bool(run.get("u") or run.get("href"))
            f.color.rgb = _rgb(text.get("color") or INK)
            f.name = FONTS.get(font, FONTS["sans"])
            r_pr = r._r.get_or_add_rPr()
            r_pr.find(qn("a:latin")).set("pitchFamily", PITCH.get(font, "34"))
            if run.get("s"):
                r_pr.set("strike", "sngStrike")
            href = run.get("href")
            if href and re.match(r"(?i)(https?|mailto):", href):
                r.hyperlink.address = _clean(href)


def _shape(shapes: Any, el: dict[str, Any], place: _Place) -> Any:
    x, y = place.x(el["x"]), place.y(el["y"])
    w, h = place.n(el["w"]), place.n(el["h"])
    geom = el.get("geom")
    if geom in GEOMETRY:
        shape = shapes.add_shape(GEOMETRY[geom], x, y, w, h)
        _plain(shape)
        _paint(shape, el.get("fill"), el.get("line"), el.get("line_width", 1), place)
        if geom == "round" and min(el["w"], el["h"]) > 0:
            shape.adjustments[0] = min(0.5, el.get("radius", 8) / min(el["w"], el["h"]))
    else:
        shape = shapes.add_textbox(x, y, w, h)
        if el.get("fill"):
            _paint(shape, el["fill"], None, 0, place)
    if el.get("text"):
        _write(shape.text_frame, el["text"], place)
    return shape


def _ends(ln: Any, el: dict[str, Any]) -> None:
    for tag, key in (("a:headEnd", "start_arrow"), ("a:tailEnd", "end_arrow")):
        if el.get(key):
            _sub(ln, tag, type="triangle", w="med", len="med")


def _stroke(shape: Any, el: dict[str, Any], place: _Place) -> None:
    shape.line.color.rgb = _rgb(el.get("color") or "55555C")
    shape.line.width = place.n(el.get("width", 2))
    if el.get("dash"):
        shape.line.dash_style = MSO_LINE_DASH_STYLE.DASH
    ln = shape.line._get_or_add_ln()
    if el.get("opacity", 1) < 1:
        colour = ln.find(qn("a:solidFill"))[0]
        _sub(colour, "a:alpha", val=str(round(el["opacity"] * 100_000)))
        ln.set("cap", "rnd")
    _ends(ln, el)
    _plain(shape)


def _glue(connector: Any, el: dict[str, Any], made: dict[str, tuple[Any, dict[str, Any]]]) -> None:
    """Tie the ends to the shapes they touch, so that they follow when a shape is moved."""
    c_nv = connector._element.find(qn("p:nvCxnSpPr")).find(qn("p:cNvCxnSpPr"))
    for tag, end, at in (("a:stCxn", "from", 0), ("a:endCxn", "to", -1)):
        hit = made.get(el.get(end) or "")
        if hit is None:
            continue
        shape, box = hit
        px, py = el["points"][at]
        sides = {
            "top": (box["x"] + box["w"] / 2, box["y"]),
            "left": (box["x"], box["y"] + box["h"] / 2),
            "bottom": (box["x"] + box["w"] / 2, box["y"] + box["h"]),
            "right": (box["x"] + box["w"], box["y"] + box["h"] / 2),
        }
        if box.get("geom") not in ("rect", "round", "ellipse", "diamond"):
            continue  # the other shapes number their sites differently: the end stays where it is
        for side, (sx, sy) in sides.items():
            if math.hypot(px - sx, py - sy) < 1.5:
                sites = SITES["ellipse" if box.get("geom") == "ellipse" else "rect"]
                _sub(c_nv, tag, id=str(shape.shape_id), idx=str(sites[side]))
                break


def _elbow(shapes: Any, el: dict[str, Any], place: _Place) -> Any | None:
    """A way of one or two right-angled turns as PowerPoint's own bent connector."""
    pts = el["points"]
    if len(pts) not in (3, 4):
        return None
    (x1, y1), (x2, y2) = pts[0], pts[-1]
    dx, dy = x2 - x1, y2 - y1
    if abs(dx) < 1 or abs(dy) < 1:
        return None
    level = [abs(a[1] - b[1]) < 0.5 for a, b in itertools.pairwise(pts)]
    upright = [abs(a[0] - b[0]) < 0.5 for a, b in itertools.pairwise(pts)]
    if not all(a or b for a, b in zip(level, upright, strict=True)):
        return None
    if any(level[n] == level[n + 1] for n in range(len(level) - 1)):
        return None
    across = level[0]
    c = shapes.add_connector(MSO_CONNECTOR.ELBOW, 0, 0, 1, 1)
    sp_pr = c._element.spPr
    xfrm = sp_pr.find(qn("a:xfrm"))
    # the box before turning: PowerPoint turns it about its middle
    lx, ly = (dx, dy) if across else (dy, -dx)
    cx, cy = place.x((x1 + x2) / 2), place.y((y1 + y2) / 2)
    w, h = place.n(abs(lx)), place.n(abs(ly))
    for name in ("rot", "flipH", "flipV"):
        xfrm.attrib.pop(name, None)
    if not across:
        xfrm.set("rot", "5400000")
    if lx < 0:
        xfrm.set("flipH", "1")
    if ly < 0:
        xfrm.set("flipV", "1")
    off, ext = xfrm.find(qn("a:off")), xfrm.find(qn("a:ext"))
    off.set("x", str(cx - w // 2))
    off.set("y", str(cy - h // 2))
    ext.set("cx", str(w))
    ext.set("cy", str(h))
    geom = sp_pr.find(qn("a:prstGeom"))
    geom.set("prst", "bentConnector3" if len(pts) == 4 else "bentConnector2")
    guides = geom.find(qn("a:avLst"))
    if guides is None:
        guides = _sub(geom, "a:avLst")
    if len(pts) == 4:
        turn = (pts[1][0] - x1) / dx if across else (pts[1][1] - y1) / dy
        _sub(guides, "a:gd", name="adj1", fmla=f"val {round(turn * 100_000)}")
    return c


def _line(shapes: Any, el: dict[str, Any], place: _Place, made: dict[str, Any]) -> None:
    pts = el["points"]
    if len(pts) < 2:
        return
    connector = None
    if el.get("arrow"):
        if len(pts) == 2:
            (x1, y1), (x2, y2) = pts
            connector = shapes.add_connector(
                MSO_CONNECTOR.STRAIGHT, place.x(x1), place.y(y1), place.x(x2), place.y(y2)
            )
        else:
            connector = _elbow(shapes, el, place)
    if connector is not None:
        _stroke(connector, el, place)
        _glue(connector, el, made)
        return
    builder = shapes.build_freeform(place.x(pts[0][0]), place.y(pts[0][1]), scale=1.0)
    builder.add_line_segments([(place.x(x), place.y(y)) for x, y in pts[1:]], close=False)
    free = builder.convert_to_shape()
    free.fill.background()
    _stroke(free, el, place)


def _table(shapes: Any, el: dict[str, Any], place: _Place) -> None:
    rows: list[list[str]] = el["rows"]
    cols = max((len(r) for r in rows), default=0)
    if not rows or not cols:
        return
    w, h = place.n(el["w"]), place.n(el["h"])
    frame = shapes.add_table(len(rows), cols, place.x(el["x"]), place.y(el["y"]), w, h)
    table = frame.table
    table._tbl.tblPr.find(qn("a:tableStyleId")).text = TABLE_GRID
    table.first_row = bool(el.get("header"))
    table.horz_banding = False
    for n, fraction in enumerate(el["widths"][:cols]):
        table.columns[n].width = Emu(round(w * fraction))
    for r, row in enumerate(rows):
        table.rows[r].height = Emu(h // len(rows))
        head = bool(el.get("header")) and r == 0
        for c in range(cols):
            cell = table.cell(r, c)
            cell.fill.solid()
            cell.fill.fore_color.rgb = _rgb(
                (el.get("header_fill") or "E6E6EA") if head else "FFFFFF"
            )
            text = {
                "paras": [{"runs": [{"t": row[c] if c < len(row) else ""}]}],
                "size": 13,
                "bold": head,
                "font": "sans",
                "valign": "middle",
            }
            _write(cell.text_frame, text, place)
            cell.vertical_anchor = MSO_ANCHOR.MIDDLE
            cell.margin_left = cell.margin_right = place.n(6)
            cell.margin_top = cell.margin_bottom = 0


def _picture(shapes: Any, el: dict[str, Any], place: _Place, image: ImageReader) -> None:
    try:
        inline = el.get("data")
        data = base64.b64decode(inline.split(",", 1)[1]) if inline else image(el["name"])
        with Image.open(io.BytesIO(data)) as picture:
            width, height = picture.size
            if picture.format not in ("PNG", "JPEG", "GIF"):  # PowerPoint does not take WebP
                out = io.BytesIO()
                picture.convert("RGBA").save(out, "PNG")
                data = out.getvalue()
    except (OSError, ValueError, LookupError, Image.DecompressionBombError):
        box = {**el, "geom": "rect", "fill": "F1F1F4", "line": "C9C9D1"}
        box["text"] = {"paras": [{"runs": [{"t": "image"}]}], "size": 12, "align": "center"}
        _shape(shapes, box, place)
        return
    fit = min(el["w"] / max(width, 1), el["h"] / max(height, 1))  # contained, as on the board
    w, h = width * fit, height * fit
    shapes.add_picture(
        io.BytesIO(data),
        place.x(el["x"] + (el["w"] - w) / 2),
        place.y(el["y"] + (el["h"] - h) / 2),
        place.n(w),
        place.n(h),
    )


def _theme(prs: Any) -> None:
    """16:9 layouts, the app's light colours and common fonts, for slides added later too."""
    factor = SLIDE_W / prs.slide_width
    prs.slide_width, prs.slide_height = Emu(SLIDE_W), Emu(SLIDE_H)
    for owner in (prs.slide_master, *prs.slide_layouts):
        for off in owner.element.iter(qn("a:off")):
            off.set("x", str(round(int(off.get("x")) * factor)))
        for ext in owner.element.iter(qn("a:ext")):
            if ext.get("cx") is not None:
                ext.set("cx", str(round(int(ext.get("cx")) * factor)))
    part = prs.slide_master.part.part_related_by(RT.THEME)
    root = etree.fromstring(part.blob)
    colours = {
        "dk1": INK,
        "lt1": "FFFFFF",
        "dk2": "55555C",
        "lt2": "F7F7F5",
        "accent1": "2F74E0",
        "accent2": "C2650C",
        "accent3": "1F8F4A",
        "accent4": "9A4FE0",
        "accent5": "D63384",
        "accent6": "DC3B3B",
        "hlink": "1B49AB",
        "folHlink": "642AA8",
    }
    for name, value in colours.items():
        slot = next(root.iter(qn(f"a:{name}")), None)
        if slot is not None:
            for child in list(slot):
                slot.remove(child)
            _sub(slot, "a:srgbClr", val=value)
    for group in ("a:majorFont", "a:minorFont"):
        for fonts in root.iter(qn(group)):
            fonts.find(qn("a:latin")).set("typeface", FONTS["sans"])
    part._blob = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)


def build_pptx(deck: dict[str, Any], image: ImageReader) -> bytes:
    """``deck``: {"title", "slides": [{"title", "notes", "box", "items"}]} in board coordinates."""
    prs = Presentation()
    _theme(prs)
    prs.core_properties.title = _clean(deck.get("title", ""))[:200]
    prs.core_properties.author = ""
    prs.core_properties.last_modified_by = ""
    for entry in deck["slides"]:
        title = _clean(entry.get("title") or "").strip()
        slide = prs.slides.add_slide(prs.slide_layouts[5 if title else 6])  # title only, or blank
        if title:
            holder = slide.shapes.title
            holder.left, holder.top = Emu(MARGIN), Emu(MARGIN // 3)
            holder.width, holder.height = Emu(SLIDE_W - 2 * MARGIN), Emu(TITLE_H)
            holder.text_frame.text = title
            holder.text_frame.word_wrap = True
            first = holder.text_frame.paragraphs[0]
            first.alignment = PP_ALIGN.LEFT
            first.font.size = Emu(24 * 12_700)
            first.font.bold = True
        place = _Place(entry["box"], TITLE_H + MARGIN // 2 if title else MARGIN)
        made: dict[str, tuple[Any, dict[str, Any]]] = {}
        for el in entry["items"]:
            kind = el["type"]
            if kind == "shape":
                shape = _shape(slide.shapes, el, place)
                if el.get("id"):
                    made[el["id"]] = (shape, el)
            elif kind == "line":
                _line(slide.shapes, el, place, made)
            elif kind == "table":
                _table(slide.shapes, el, place)
            elif kind == "picture":
                _picture(slide.shapes, el, place, image)
        notes = _clean(entry.get("notes") or "")
        if notes.strip():
            slide.notes_slide.notes_text_frame.text = notes
    out = io.BytesIO()
    prs.save(out)
    return out.getvalue()
