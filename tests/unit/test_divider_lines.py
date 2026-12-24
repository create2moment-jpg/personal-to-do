"""A row of stars or underscores, as a divider in a pasted log, is read at once. The signs before a
mark could be split up in many ways (``**`` or ``*`` twice), and each one was tried."""

from __future__ import annotations

import time

import pytest

from ppos.domain.note_marks import marked
from ppos.domain.note_points import points
from ppos.domain.notes import preview


@pytest.mark.parametrize("sign", ["*", "_", "*_", "**__"])
@pytest.mark.parametrize("end", ["", " ", "x", "{important}x", " {important} x"])
def test_a_row_of_signs_is_read_at_once(sign: str, end: str) -> None:
    # took more than half a second, and 1.6 times as long with each sign more
    row = (sign * 30)[:30]
    begun = time.process_time()
    preview(f"Log\n{row}{end}\ndone")
    marked(f"{row}{end}\nAna {{decision}}")
    points(f"- [ ] {row}{end}")
    assert time.process_time() - begun < 0.2


@pytest.mark.parametrize("open_", ["**", "*", "_", "__", "***", "**_", "~~*", "==__", "*~~**"])
def test_a_mark_after_the_signs_is_still_read(open_: str) -> None:
    line = f"- [ ] {open_}{{question}} Who?"
    assert [m.marks for m in marked(line)] == [("question",)]
    assert "{" not in preview(line)


def test_a_sign_with_a_space_after_it_opens_nothing() -> None:
    assert marked("*~~* {question} Who?") == []
    assert preview("~~* {question} Who?") == "{question} Who?"
