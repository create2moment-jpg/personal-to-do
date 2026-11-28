import io
import json
import zipfile

import pytest

from ppos.domain import miro_import
from ppos.shared.errors import ValidationError


def _zip(members: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, data in members.items():
            z.writestr(name, data)
    return buf.getvalue()


API_ITEMS = {
    "name": "Sprint retro",
    "data": [
        {
            "id": "f1",
            "type": "frame",
            "data": {"title": "Went well"},
            "position": {"x": 200, "y": 150},
            "geometry": {"width": 400, "height": 300},
        },
        {
            "id": "s1",
            "type": "sticky_note",
            "data": {"content": "<p>Fast <strong>reviews</strong> &amp; demos</p>"},
            "style": {"fillColor": "light_green"},
            "position": {"x": 100, "y": 100},
            "geometry": {"width": 100, "height": 100},
            "parent": {"id": "f1"},
        },
        {
            "id": "sh",
            "type": "shape",
            "data": {"content": "Decision", "shape": "rhombus"},
            "style": {"fillColor": "#ffcc00"},
            "position": {"x": 600, "y": 100},
            "geometry": {"width": 120, "height": 80},
        },
        {
            "id": "c1",
            "type": "card",
            "data": {"title": "Fix login", "description": "before Friday"},
            "position": {"x": 800, "y": 100},
            "geometry": {"width": 300},
        },
        {"id": "img", "type": "image", "position": {"x": 0, "y": 0}},
        {
            "id": "k1",
            "type": "connector",
            "startItem": {"id": "s1"},
            "endItem": {"id": "sh"},
            "captions": [{"content": "leads to"}],
        },
        {"id": "k2", "type": "connector", "startItem": {"id": "s1"}, "endItem": {"id": "img"}},
    ],
}


def test_miro_api_json_keeps_layout_text_and_arrows() -> None:
    got = miro_import.parse("board.json", json.dumps(API_ITEMS).encode())
    assert got.title == "Sprint retro" and got.source == "Miro JSON"
    kinds = [i["kind"] for i in got.items]
    assert kinds == ["frame", "sticky", "shape", "sticky", "connector"]
    frame, sticky, shape, card, arrow = got.items
    assert (frame["x"], frame["y"], frame["text"]) == (0, 0, "Went well")
    # child centre is relative to the frame's top-left: (0+100-50, 0+100-50)
    assert (sticky["x"], sticky["y"]) == (50, 50)
    assert sticky["text"] == "Fast reviews & demos" and sticky["color"] == "green"
    assert shape["style"] == {"shape": "diamond"} and shape["color"] == "#ffcc00"
    assert card["text"] == "Fix login\nbefore Friday" and card["h"] == 300
    assert (arrow["_from"], arrow["_to"], arrow["text"]) == ("1", "2", "leads to")
    assert got.skipped == 2  # the image and the arrow pointing at it


def test_csv_export_becomes_a_grid_of_stickies_with_tags() -> None:
    data = "﻿Content,Tags\nCall supplier,urgent; ops\n\n<p>Book room</p>,\n".encode()
    got = miro_import.parse("Ideas.csv", data)
    assert got.title == "Ideas"
    assert [i["text"] for i in got.items] == ["Call supplier\n#urgent #ops", "Book room"]
    assert (got.items[1]["x"], got.items[1]["y"]) == (200, 0)


def test_headerless_csv_uses_the_first_column() -> None:
    got = miro_import.parse("x.csv", b"one\ntwo\n")
    assert [i["text"] for i in got.items] == ["one", "two"]


def test_rtb_with_readable_json_is_imported() -> None:
    data = _zip({"meta.json": b'{"v": 1}', "board/canvas.json": json.dumps(API_ITEMS).encode()})
    got = miro_import.parse("Retro.rtb", data)
    assert got.source == "Miro backup (.rtb)" and len(got.items) == 5


@pytest.mark.parametrize("data", [b"\x00\x01binary", _zip({"canvas.json": b"\x8a\x00enc"})])
def test_unreadable_rtb_explains_how_to_export_csv(data: bytes) -> None:
    with pytest.raises(ValidationError, match="Export to CSV"):
        miro_import.parse("Retro.rtb", data)


def test_unknown_files_are_refused() -> None:
    with pytest.raises(ValidationError):
        miro_import.parse("notes.txt", b"hello")
    with pytest.raises(ValidationError):
        miro_import.parse("x.json", b'{"nothing": true}')
