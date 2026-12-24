"""A link whose words hold brackets is its words, never an inner address."""

from __future__ import annotations

import pytest

from ppos.domain import minutes, notes
from ppos.domain.board_outcomes import parse_outline
from ppos.domain.note_points import points
from ppos.domain.wikilinks import snippet

FILE = "/api/notes/files/" + "a" * 64 + ".xlsx"
NAMES = {
    r"Budget \[q3\].xlsx": "Budget [q3].xlsx",
    r"Budget [q3].xlsx": "Budget [q3].xlsx",
    "[^1] [!note].pdf": "[^1] [!note].pdf",
    r"Budget \[q3.xlsx": "Budget [q3.xlsx",
    r"Budget q3\].xlsx": "Budget q3].xlsx",
    r"my\_file \[v1\]\_x.xlsx": "my_file [v1]_x.xlsx",
}


@pytest.mark.parametrize("written", NAMES)
@pytest.mark.parametrize("address", [f'{FILE} "2 KB"', FILE, "<some file.xlsx>", "notes/a_(b).md"])
def test_only_the_words(written: str, address: str) -> None:
    line, said = f"See [{written}]({address}) now", f"See {NAMES[written]} now"
    assert minutes.words(line) == said
    assert parse_outline("T", f"- {line}", 3).root.children[0].text == said
    assert notes.preview(line).replace("_", "") == said.replace("_", "")
    (point,) = points(f"- [ ] {line}")
    assert point.text.replace("_", "") == said.replace("_", "")


def test_a_web_address_stays_in_minutes_and_links_do_not_run_together() -> None:
    assert minutes.words(r"[a \[1\]](https://x.example/p) and [b](https://y.example)") == (
        "a [1] (https://x.example/p) and b (https://y.example)"
    )
    assert minutes.words(r"![plan \[2\]](/api/notes/files/x.png) k") == "plan [2] k"
    assert minutes.words(r"\[no link\](x) [[Note]](y)") == "[no link](x) Note(y)"
    assert minutes.words("[ ] " + "[a" * 20_000).startswith("[ ] [a")  # and it stays quick


def test_an_excerpt_around_a_name_has_no_inner_address() -> None:
    link = rf'[Budget \[q3\].xlsx]({FILE} "2 KB")'
    body = f"{link} for [[Ana]], then {link} and more"
    at = body.index("[[Ana]]")
    for width in range(5, 130, 3):
        text = snippet(body, at, at + 7, width)
        assert "/api/" not in text and "aaaa" not in text and "[[Ana]]" in text
    assert r"Budget \[q3\].xlsx for [[Ana]], then Budget" in snippet(body, at, at + 7, 200)


def test_a_link_around_a_picture_and_a_picture_with_a_width() -> None:
    assert minutes.words("[![plan](a.png)](https://x.example) k") == "plan (https://x.example) k"
    assert notes.preview("![plan|400](a.png) and ![](b.png)[c](<d e.md>)") == "plan and c"
    assert notes.preview("a [x](y (z) b") == "a x b"  # as before: up to the first bracket
    assert notes.preview("[one\n\ntwo](x)") == "[one two](x)"  # not over a paragraph


def test_a_bracket_in_what_stands_after_the_address() -> None:
    assert minutes.words(f'[a]({FILE} "v (2) KB") k') == "a k"


def test_a_link_without_words_is_its_address() -> None:
    assert notes.preview("[](http://e.x)") == "http://e.x"
    assert "/api/" not in notes.preview(f"k [](<{FILE}>)")
    assert "/api/" not in notes.preview(f"k []({FILE})")


def test_an_excerpt_in_a_long_note_with_a_very_long_name() -> None:
    link = f"[{'word ' * 900}]({FILE})"  # begins before the part that is looked at
    body = f"{link} for [[Ana]] and {link}"
    at = body.index("[[Ana]]")
    for width in range(5, 130, 3):
        text = snippet(body, at, at + 7, width)
        assert "/api/" not in text and "aaaa" not in text and "[[Ana]]" in text
