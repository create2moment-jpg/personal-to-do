"""A board as PowerPoint: what is written is real shapes, lines, tables and notes."""

from __future__ import annotations

import base64
import io
import itertools
import sys

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from pptx import Presentation
from pptx.oxml.ns import qn

from ppos.infrastructure.pptx_export import build_pptx


def _image(fmt: str) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (20, 10), "red").save(out, fmt)
    return out.getvalue()


def _slide(items: list, **more) -> dict:
    return {
        "title": "",
        "notes": "",
        "box": {"x": 0, "y": 0, "w": 1000, "h": 500},
        "items": items,
    } | more


def _words(text: str) -> dict:
    return {"paras": [{"runs": [{"t": text, "b": True}]}], "size": 14, "align": "center"}


def _open(deck: dict, image=lambda name: _image("WEBP")):
    return Presentation(io.BytesIO(build_pptx(deck, image)))


def _ends(connector):
    """Where a bent connector starts, turns first and ends, from what the file says."""
    xfrm = connector._element.spPr.find(qn("a:xfrm"))
    off, ext = xfrm.find(qn("a:off")), xfrm.find(qn("a:ext"))
    w, h = int(ext.get("cx")), int(ext.get("cy"))
    cx, cy = int(off.get("x")) + w / 2, int(off.get("y")) + h / 2
    guide = connector._element.spPr.find(qn("a:prstGeom")).find(qn("a:avLst")).find(qn("a:gd"))
    adj = int(guide.get("fmla").split()[1]) / 100_000 if guide is not None else 1.0

    def place(u: float, v: float) -> tuple[float, float]:
        x, y = (u - 0.5) * w, (v - 0.5) * h
        x = -x if xfrm.get("flipH") == "1" else x
        y = -y if xfrm.get("flipV") == "1" else y
        if xfrm.get("rot") == "5400000":
            x, y = -y, x
        return cx + x, cy + y

    return place(0, 0), place(adj, 0), place(1, 1)


@pytest.mark.parametrize("sx,sy,across", itertools.product((1, -1), (1, -1), (True, False)))
def test_right_angle_arrows_are_connectors_that_run_as_drawn(
    sx: int, sy: int, across: bool
) -> None:
    a, b = (500, 250), (500 + 300 * sx, 250 + 120 * sy)
    if across:
        mid = a[0] + 100 * sx
        points = [a, (mid, a[1]), (mid, b[1]), b]
    else:
        mid = a[1] + 40 * sy
        points = [a, (a[0], mid), (b[0], mid), b]
    line = {"type": "line", "arrow": True, "points": points, "end_arrow": True}
    (c,) = _open({"slides": [_slide([line])]}).slides[0].shapes
    assert c._element.spPr.find(qn("a:prstGeom")).get("prst") == "bentConnector3"
    # the same scale and offset as the writer's for this box
    k = min((12_192_000 - 548_640) / 1000, (6_858_000 - 548_640) / 500)
    dx = 274_320 + (12_192_000 - 548_640 - 1000 * k) / 2
    dy = 274_320 + (6_858_000 - 548_640 - 500 * k) / 2
    for got, (x, y) in zip(_ends(c), (points[0], points[1], points[-1]), strict=True):
        assert got == pytest.approx((x * k + dx, y * k + dy), abs=20)


def test_a_slide_has_real_shapes_tied_arrows_a_table_and_notes() -> None:
    shape = {"type": "shape", "id": "a", "geom": "round", "x": 0, "y": 0, "w": 200, "h": 100}
    round_ = {"type": "shape", "id": "b", "geom": "ellipse", "x": 400, "y": 0, "w": 200, "h": 100}
    deck = {
        "title": "Orders",
        "slides": [
            _slide(
                [
                    shape | {"fill": "#C6E2FF", "line": "55555C", "text": _words("In\x0bbox")},
                    round_,
                    {
                        "type": "line",
                        "arrow": True,
                        "points": [(200, 50), (400, 50)],
                        "from": "a",
                        "to": "b",
                    },
                    {"type": "line", "points": [(0, 300), (50, 320), (90, 300)]},
                    {
                        "type": "table",
                        "x": 0,
                        "y": 350,
                        "w": 400,
                        "h": 100,
                        "rows": [["Step", "Days"], ["Pick", "1"]],
                        "widths": [0.5, 0.5],
                        "header": True,
                    },
                    {"type": "picture", "name": "p", "x": 600, "y": 300, "w": 100, "h": 100},
                ],
                title="How it goes",
                notes="Say this",
            ),
            _slide([]),
        ],
    }
    prs = _open(deck)
    assert (prs.slide_width, prs.slide_height) == (12_192_000, 6_858_000)
    first, second = prs.slides
    title, box, oval, arrow, pen, table, picture = first.shapes
    assert title.text_frame.text == "How it goes"
    assert box.text_frame.text == "Inbox" and box.text_frame.paragraphs[0].runs[0].font.bold
    ties = arrow._element.find(qn("p:nvCxnSpPr")).find(qn("p:cNvCxnSpPr"))
    assert [(e.tag, e.get("id"), e.get("idx")) for e in ties] == [
        (qn("a:stCxn"), str(box.shape_id), "3"),
        (qn("a:endCxn"), str(oval.shape_id), "2"),
    ]
    assert (pen.has_text_frame and pen.text_frame.text) == ""
    assert table.table.cell(1, 0).text == "Pick"
    assert picture.image.content_type == "image/png"  # a WebP is written as PNG
    assert picture.width == 2 * picture.height  # contained, not stretched
    assert first.notes_slide.notes_text_frame.text == "Say this"
    assert not second.has_notes_slide
    assert not [e for s in first.shapes for e in s._element.findall(qn("p:style"))]


def test_the_route_takes_a_deck_and_refuses_what_is_not_one(client) -> None:
    deck = {"slides": [_slide([{"type": "picture", "name": "../../etc/passwd", "w": 10, "h": 10}])]}
    r = client.post("/api/board-export/pptx", json=deck)
    assert r.status_code == 200, r.text
    (placeholder,) = Presentation(io.BytesIO(r.content)).slides[0].shapes
    assert placeholder.text_frame.text == "image"
    for bad in (
        {"slides": []},
        {"slides": [_slide([{"type": "video"}])]},
        {"slides": [_slide([{"type": "shape", "x": 1e9}])]},
    ):
        assert client.post("/api/board-export/pptx", json=bad).status_code == 422


def test_without_the_package_the_app_runs_and_the_export_says_what_to_do(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(sys.modules, "ppos.infrastructure.pptx_export", None)
    box = {"x": 0, "y": 0, "w": 1600, "h": 900}
    r = client.post("/api/board-export/pptx", json={"slides": [{"box": box, "items": []}]})
    assert r.status_code == 503 and "ppos refresh" in r.json()["detail"]


def test_the_newer_shapes_are_native_and_an_icon_is_a_picture_sent_along(client) -> None:
    geoms = ["cylinder", "cloud", "document", "hexagon", "parallelogram", "triangle", "callout"]
    items = [
        {"type": "shape", "geom": g, "x": n * 100, "y": 0, "w": 80, "h": 60, "text": _words(g)}
        for n, g in enumerate(geoms)
    ]
    data = "data:image/png;base64," + base64.b64encode(_image("PNG")).decode()
    items.append({"type": "picture", "name": "", "data": data, "x": 0, "y": 100, "w": 20, "h": 10})
    r = client.post("/api/board-export/pptx", json={"slides": [_slide(items)]})
    assert r.status_code == 200, r.text
    *shapes, icon = Presentation(io.BytesIO(r.content)).slides[0].shapes
    assert [s.text_frame.text for s in shapes] == geoms
    assert len({s.auto_shape_type for s in shapes}) == len(geoms)
    assert icon.image.size == (20, 10)
    bad = items[-1] | {"data": "http://example.invalid/x.png"}
    assert (
        client.post("/api/board-export/pptx", json={"slides": [_slide([bad])]}).status_code == 422
    )


def test_a_marker_stroke_is_see_through() -> None:
    stroke = {"type": "line", "points": [[0, 0], [100, 40], [200, 0]], "color": "#ffd60a"}
    stroke |= {"width": 18, "opacity": 0.45}
    (shape,) = _open({"slides": [_slide([stroke])]}).slides[0].shapes
    (alpha,) = shape._element.iter(qn("a:alpha"))
    assert alpha.get("val") == "45000"
