"""Formatted text in notes (B-102): search, previews, headings and links see the words."""

from __future__ import annotations

import json
import re

from ppos.bootstrap import Container
from ppos.domain.note_content import lost_words
from ppos.domain.notes import preview
from ppos.domain.text_format import COLORS, FONTS, TAGS, words_only
from ppos.domain.wikilinks import headings, snippet, unlinked_mentions
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, REPO_ROOT

RED, BIG = '<span style="color: crimson">', '<span style="font-size: 2em">'
MIDDLE = '<span style="display: block; text-align: center">'
BODY = f"# {MIDDLE}Garden <u>plan</u></span>\n\nWater the {RED}**tomatoes**</span> da<u>il</u>y\n"


def test_one_list_in_the_editor_the_services_and_the_search_index() -> None:
    sql = (DEFAULT_MIGRATIONS_DIR / "0043_note_formats.up.sql").read_text()
    assert re.findall(r"'(<[^']+>)', ''", sql) == [*TAGS, *TAGS]
    web = (REPO_ROOT / "apps/web/src/lib/noteFormats.ts").read_text()
    lists = re.findall(r"_CSS[^=]*= \{(.+)\}", web)
    assert {v for x in lists for v in re.findall(r'"(.+?)"', x)} == {*COLORS, *FONTS}


def test_search_finds_words_and_not_tags(container: Container) -> None:
    note = container.notes.create("Beds", BODY)
    find = lambda q: [h.entity_id for h in container.search(q)]  # noqa: E731
    assert find("tomatoes") == find("daily") == [note.id]
    assert find("crimson") == find("span") == []
    container.notes.update(note.id, {"body": BODY + f"\n{BIG}leeks</span>\n"})
    assert find("leeks") == [note.id]
    assert find("font") == []
    assert container.notes.get(note.id).body == BODY + f"\n{BIG}leeks</span>\n"


def test_words_only() -> None:
    assert words_only(BODY) == "# Garden plan\n\nWater the **tomatoes** daily\n"
    other = '<span style="color: red">x</span'  # not ours: text the person wrote
    assert words_only(other) == other
    assert headings(BODY) == [(1, "Garden plan")]
    assert preview(BODY) == "Garden plan Water the tomatoes daily"
    for cut in range(len(BODY)):
        assert not re.search(r"span|style|<|u>", preview(BODY[:cut])), BODY[:cut]
        assert not re.search(r"span|style|<|u>", snippet(BODY, cut, cut + 3, 20)), cut
    assert unlinked_mentions(f"{RED}x</span> crimson", "Crimson") == [(38, 45)]
    assert lost_words(BODY, words_only(BODY)) == []


def test_code_keeps_its_tags() -> None:
    cases = json.loads((REPO_ROOT / "tests/fixtures/words_only.json").read_text())
    for text, words in cases:
        assert words_only(text) == words
