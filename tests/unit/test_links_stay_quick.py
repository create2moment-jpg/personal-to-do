"""Reading links takes time that grows with the text, not with its square: a pasted log is full of
brackets. The growth is compared, not the seconds, so it holds on a busy machine."""

from __future__ import annotations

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
    for _ in range(3):
        begun = time.process_time()  # of this process: others on the machine do not count
        read(text)
        best = min(best, time.process_time() - begun)
        if best > 1:
            break
    return best


def grows_with_the_text(read: Callable[[str], object], text: Callable[[int], str]) -> None:
    small, big = took(read, text(50_000)), took(read, text(200_000))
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


def test_many_excerpts_of_one_note() -> None:
    text = r"\[INFO\] [[Ana]] started \[ok\] " * 1600
    at = [m.start for m in wikilinks.parse_links(text)][:200]

    def read(body: str) -> None:
        for a in at:
            wikilinks.snippet(body, a, a + 7)

    assert took(read, text * 4) < max(0.2, 3 * took(read, text))  # not the whole note each time
