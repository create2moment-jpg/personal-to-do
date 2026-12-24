"""Reading links takes time that grows with the text, not with its square: a pasted log is full of
brackets. The growth is compared, not the seconds, so it holds on a busy machine."""

from __future__ import annotations

import gc
import time
from collections.abc import Callable

import pytest

from ppos.domain import minutes, notes, wikilinks
from ppos.domain.board_outcomes import parse_outline
from ppos.domain.note_points import points
from ppos.infrastructure.sqlite_repos import _snippet_words

PIECES = {
    "escaped words": r"\[INFO\] started \[ok\] ",
    "escaped numbers": r"as shown \[1\] and ",
    "plain brackets": "[INFO] started [ok] ",
    "link not closed": "[a](x ",
    "picture not closed": "![a](x ",
    "address not closed": "[a](<b ",
    "kept file not closed": "[a](/api/notes/files/x ",
    "title not closed": '[a](/api/notes/files/x "t ',
    "one bracket": "[a ",
    "escaped bracket": r"\[a ",
    "two brackets": "[[a ",
    "wiki with an alias": "[[a|b ",
    "wiki with a heading": "[[a#b ",
    "only two brackets": "[[",
    "embed": "![[a ",
    "picture": "![",
    "picture with words": "![a ",
    "less than": "<",
    "brackets closed": "]",
    "round brackets": "](",
    "round pairs": "](a(b)",
    "round open": "[a](b(",
    "backslashes": "\\",
}
READERS: dict[str, Callable[[str], object]] = {
    "minutes": minutes.words,
    "mind map": lambda t: parse_outline("T", f"- {t}", 3),
    "preview": notes.preview,
    "search excerpt": _snippet_words,
    "points": lambda t: points(f"- [ ] {t}"),
    "links": wikilinks.parse_links,
    "tags": notes.inline_tags,
    "excerpt": lambda t: wikilinks.snippet(t, len(t) // 2, len(t) // 2 + 5),
}


def took(read: Callable[[str], object], text: str) -> float:
    best = 9e9
    gc.collect()
    gc.disable()  # in a full run it walks through what all the other tests left behind
    try:
        for _ in range(3):
            begun = time.process_time()  # of this process: others on the machine do not count
            read(text)
            best = min(best, time.process_time() - begun)
            if best > 5:
                break
    finally:
        gc.enable()
    return best


def grows_with_the_text(read: Callable[[str], object], text: Callable[[int], str]) -> None:
    # A busy machine makes a few milliseconds look long, once; reading that is really slow (16 times
    # as long) is so in every measurement.
    for _ in range(4):
        small, big = took(read, text(50_000)), took(read, text(200_000))
        if big < max(0.05, 9 * small):
            break
    # four times the text: about 4 times as long, 16 times if every place looks at all the rest
    assert big < max(0.05, 9 * small), f"{small:.3f} s for 50 KB, {big:.3f} s for 200 KB"
    assert big < 5


@pytest.mark.parametrize("reader", READERS)
@pytest.mark.parametrize("piece", PIECES)
def test_many_of_the_same(piece: str, reader: str) -> None:
    p = PIECES[piece]
    grows_with_the_text(READERS[reader], lambda n: p * (n // len(p)))


@pytest.mark.parametrize("reader", READERS)
@pytest.mark.parametrize("end", ["", "](x)", "](/api/notes/files/x.pdf)"])
def test_brackets_nested_deeply(end: str, reader: str) -> None:
    grows_with_the_text(READERS[reader], lambda n: "[a" * (n // 4) + "]" * (n // 4) + end)
    grows_with_the_text(READERS[reader], lambda n: "![" * (n // 6) + "[a](x)" * (n // 12) + end)


MARKS = {
    "stars not closed": "**a ",
    "stars that only close": "a** ",
    "one star": "*a ",
    "two underscores": "__a ",
    "one underscore": "_a ",
    "waves": "~~a ",
    "equals": "==a ",
    "crossed": "**a *b ",
    "backticks": "`",
    "two and one backtick": "``a `b ",
    "spaces": " ",
    "tabs": "\t",
    "dashes": "-",
    "bars": "|",
    "dashes with a word": "---x",
    "task link not closed": "[task](#/task/a",
    "wrapped lines": "\n  a",
}
LINES: dict[str, Callable[[str], object]] = {
    **{k: READERS[k] for k in ("minutes", "mind map", "preview", "search excerpt", "points")},
    "lines": lambda t: minutes.read_lines(f"- a{t}"),
    "whole lines": minutes.read_lines,
}


@pytest.mark.parametrize("reader", LINES)
@pytest.mark.parametrize("piece", MARKS)
def test_many_marks_that_nothing_closes(piece: str, reader: str) -> None:
    p = MARKS[piece]
    grows_with_the_text(LINES[reader], lambda n: p * (n // len(p)))
    grows_with_the_text(LINES[reader], lambda n: p * (n // len(p)) + "x")


def test_an_address_that_is_only_spaces() -> None:
    grows_with_the_text(notes.preview, lambda n: "[a](" + " " * n)


@pytest.mark.parametrize(
    ("text", "said"),
    [
        ("**a** *b* __c__ _d_ ~~e~~ ==f==", "a b c d e f"),
        ("***a***", "a"),
        ("**a **b** c", "a **b c"),
        ("** a** b**", "** a** b**"),
        ("**a\nb** c", "**a b** c"),
        ("**a\n**b**", "**a b"),
        ("****", "****"),
        ("*****", "*"),
        ("snake_case_name _x_", "snake_case_name x"),
        ("2 * 3 * 4 *5*", "2 * 3 * 4 5"),
        ("`**a**` **b**", "**a** b"),
        ("``a ` b`` `c", "a ` b `c"),
        ("```a` b", "`a` b"),
        ("`````", "`"),
        ("`a\nb` `c`", "`a b c`"),
        ("a   [task](#/task/ab) b", "a b"),
        ("![task](#/task/ab)", "task"),
    ],
)
def test_the_words_are_the_same_as_before(text: str, said: str) -> None:
    assert minutes.words(text) == said


def test_many_excerpts_of_one_note() -> None:
    text = r"\[INFO\] [[Ana]] started \[ok\] " * 1600
    at = [m.start for m in wikilinks.parse_links(text)][:200]

    def read(body: str) -> None:
        for a in at:
            wikilinks.snippet(body, a, a + 7)

    assert took(read, text * 4) < max(0.2, 3 * took(read, text))  # not the whole note each time


class _Counted(int):
    """A place in the text that says how often it was compared."""

    compared = 0

    def __lt__(self, other: int) -> bool:
        _Counted.compared += 1
        return int(self) < other

    def __le__(self, other: int) -> bool:
        _Counted.compared += 1
        return int(self) <= other

    def __gt__(self, other: int) -> bool:
        _Counted.compared += 1
        return int(self) > other

    def __ge__(self, other: int) -> bool:
        _Counted.compared += 1
        return int(self) >= other


def test_a_mention_is_looked_up_among_the_code_spans_not_compared_with_each(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real = wikilinks.code_ranges
    monkeypatch.setattr(
        wikilinks,
        "code_ranges",
        lambda body: [(_Counted(a), _Counted(b)) for a, b in real(body)],
    )
    many = 1000
    body = "Roadmap `x` [[Other]] `Roadmap` " * many
    _Counted.compared = 0
    found = wikilinks.unlinked_mentions(body, "Roadmap")
    assert len(found) == many  # not the ones in code
    # sorted once and looked up: compared with each other this is millions
    assert _Counted.compared < 100 * many
