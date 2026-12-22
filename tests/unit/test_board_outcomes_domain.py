from datetime import datetime, timezone
from typing import Any

from ppos.domain.board_outcomes import (
    START,
    items_to_markdown,
    layout_mindmap,
    parse_outline,
    plain_words,
)
from ppos.domain.boards import BoardItem, frame_around, reading_order

AT = datetime(2026, 11, 24, tzinfo=timezone.utc)


def item(iid: str, kind: str, text: str = "", x: float = 0, y: float = 0, **kw: Any) -> BoardItem:
    kw.setdefault("w", 100.0)
    kw.setdefault("h", 100.0)
    return BoardItem(iid, "b", kind, AT, AT, x, y, text=text, **kw)


def arrow(a: str, b: str, text: str = "") -> BoardItem:
    return item(f"{a}-{b}", "connector", text, from_id=a, to_id=b)


def test_reading_order_and_frames() -> None:
    a, b, c = item("a", "sticky", y=12), item("b", "sticky", x=200), item("c", "sticky", y=300)
    assert [i.id for i in reading_order([c, b, a])] == ["a", "b", "c"]  # a and b are one row
    outer = item("o", "frame", x=-50, y=-50, w=900, h=900)
    inner = item("n", "frame", x=-20, y=-20, w=200, h=200)
    assert frame_around(a, [outer, inner]) is inner
    assert frame_around(inner, [outer, inner]) is outer and frame_around(outer, [inner]) is None


def test_markdown_keeps_every_word() -> None:
    items = [
        item("f", "frame", "Ideas", w=2000, h=2000),
        item("a", "sticky", "First\nsecond line", 10, 10),
        item("b", "sticky", "# not a heading", 10, 200),
        item("c", "shape", "Child", 10, 400),
        item("n", "frame", "Inner", 1000, 10, w=500, h=500),
        item("d", "text", "1. deep", 1100, 100),
        item("t", "table", "A|B\tC\n1\t2", 10, 900),
        item("m", "comment", "why?", 0, 0, to_id="a"),
        item("r", "comment", "because", 0, 0, to_id="m"),
        item("p", "image", "a" * 64 + ".png", 10, 1200),
        item("far", "sticky", "outside", 9000, 0),
        arrow("a", "c", "leads to"),
        arrow("b", "c"),
        arrow("c", "far"),
    ]
    frame, chosen = items[0], [i for i in items[1:] if i.id != "far" and i.kind != "connector"]
    md = items_to_markdown(chosen, items, {}, frame)
    assert md.text == (
        "- First  \n"
        "  second line\n"
        "  - Comment: why?\n"
        "  - Comment: because\n"
        "  - leads to: Child\n"
        "- \\# not a heading\n"
        "  - → Child\n"
        "\n| A\\|B | C |\n| --- | --- |\n| 1 | 2 |\n"
        "\n## Inner\n\n"
        "- 1\\. deep"
    )
    assert md.left_out == {"image": 1, "arrow": 1}


def test_arrows_in_a_circle_lose_nothing() -> None:
    items = [
        item("a", "sticky", "A"),
        item("b", "sticky", "B", 200),
        arrow("a", "b"),
        arrow("b", "a"),
    ]
    assert items_to_markdown(items[:2], items, {}).text == "- A\n  - B\n    - → A"


def test_outline() -> None:
    body = (
        "---\ntags: x\n---\n# Trip\nIntro text\n## Where\n- [ ] **Lisbon**, see [[Ana|her]]\n"
        "  goes on\n    - Old *town*\n- [Porto](https://example.com)\n\n```\n# code\n- x\n```\n"
        "## When\n1. May\n#### Late\n- snake_case_name\n"
    )
    out = parse_outline("Trip", body, 6)
    assert [(p.text, len(p.children)) for p in out.root.walk()] == [
        ("Trip", 2), ("Where", 2), ("Lisbon, see her goes on", 1), ("Old town", 0), ("Porto", 0),
        ("When", 2), ("May", 0), ("Late", 1), ("snake_case_name", 0),
    ]  # fmt: skip
    assert out.left_out == 5  # the intro and the code block
    assert parse_outline("Trip", body, 1).count == 3
    assert parse_outline("Trip", body, 1).too_deep == 6


def test_mindmap_never_overlaps() -> None:
    body = "\n".join(
        f"# H{n}\n" + "\n".join(f"- {'long words ' * (m * 6)}x" for m in range(4)) for n in range(5)
    )
    nodes = layout_mindmap(parse_outline("Root", body, 6).root, 50, -20)
    assert nodes[0].x == 50 and min(n.y for n in nodes) >= -20 and len(nodes) == 26
    for a in nodes:
        for b in nodes:
            if a is not b:
                apart = a.x + a.w <= b.x or b.x + b.w <= a.x or a.y + a.h <= b.y or b.y + b.h <= a.y
                assert apart, (a.point.text, b.point.text)


def test_lists_and_bold_words_of_an_item_stay_what_they_are() -> None:
    items = [
        item("a", "sticky", "Trip **soon**\n- [ ] Book\n- [x] # Pay\n* Pack\nand go"),
        item("b", "sticky", "- one\n- two", 0, 300),
    ]
    assert items_to_markdown(items, items, {}).text == (
        "- Trip **soon**\n  - [ ] Book\n  - [x] \\# Pay\n  - Pack\n  - and go\n- one\n- two"
    )


def test_plain_words_keep_everything_but_the_marks() -> None:
    assert plain_words("**a *b* c** ***d*** ~~e~~ <u>f</u> 2**3 5 * 3 * 2 *") == (
        "a b c d e f 2**3 5 * 3 * 2 *"
    )
    assert plain_words("- [x] **Pay**\n1. go\n[the plan](https://x.org/a_*b*)") == (
        "- [x] Pay\n1. go\nthe plan (https://x.org/a_*b*)"
    )
    assert [START.sub("", t) for t in ("- [ ] a", "- [x] a", "- a", "2. a", "a - b")] == [
        "a",
        "- [x] a",
        "a",
        "a",
        "a - b",
    ]
