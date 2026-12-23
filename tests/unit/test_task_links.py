"""The pure rules of a line tied to a task (B-120)."""

from datetime import datetime, timedelta, timezone

from ppos.domain.task_links import (
    box_done,
    line_of,
    set_boxes,
    task_ids,
    without_box_letters,
)

A = "- [ ] one [task](#/task/a1)"
AT = datetime(2026, 11, 24, tzinfo=timezone.utc)


def test_ids_are_found_but_not_in_code() -> None:
    text = f"{A}\nsee `[task](#/task/no)`\n\n```\n[task](#/task/no2)\n```\n- [x] [task](#/task/a1)"
    assert task_ids(text) == ["a1"]
    assert task_ids("![task](#/task/pic) [Task](#/task/x) [task](#/task/b?c)") == []


def test_only_the_box_letter_of_a_tied_checklist_line_changes() -> None:
    text = (
        f"\ufeff# H\r\n{A}\r\n- [X] two [task](#/task/b2) after\r\n"
        "> 3. [ ] quoted [task](#/task/c3)\r\n- plain [task](#/task/a1)\r\n- [ ] not tied\r\n"
    )
    done = {"a1": True, "b2": False, "c3": True}
    assert set_boxes(text, done.get) == (
        "\ufeff# H\r\n- [x] one [task](#/task/a1)\r\n- [ ] two [task](#/task/b2) after\r\n"
        "> 3. [x] quoted [task](#/task/c3)\r\n- plain [task](#/task/a1)\r\n- [ ] not tied\r\n"
    )
    assert set_boxes(text, lambda _: None) == text
    assert set_boxes("- [X] two [task](#/task/b2)", lambda _: True).startswith("- [X]")
    assert without_box_letters("- [x] one [task](#/task/a1)", lambda _: True) == A


def test_a_deleted_task_counts_only_for_a_note_not_saved_since() -> None:
    assert box_done(True, None, AT) is True
    assert box_done(True, AT + timedelta(1), AT) is True
    assert box_done(True, AT - timedelta(1), AT) is None


def test_the_words_of_the_line() -> None:
    assert line_of("x\n  - [x] **Send** [[Ana|her]] figures [task](#/task/a1)", {"a1"}) == (
        "a1",
        "**Send** her figures",
    )
    assert line_of(A, {"other"}) is None


def test_a_link_after_a_line_break_belongs_to_the_item_box() -> None:
    link = "[task](#/task/a)"
    for text in (
        f"- [ ] one\\\n  more {link}\n",
        f"- [ ] one  \n  more {link}\n",
        f"- [ ] one\nmore {link}\n",
        f"> - [ ] one\\\n>   more {link}\n",
    ):
        assert set_boxes(text, lambda _: True) == text.replace("[ ]", "[x]"), text
    for text in (
        f"- [ ] one\n\n  second paragraph {link}\n",
        f"- [ ] one\n  - sub {link}\n",
        f"- [ ] one\n# head {link}\n",
        f"text\nmore {link}\n",
    ):
        assert set_boxes(text, lambda _: True) == text, text


def test_a_block_below_an_item_is_not_part_of_it() -> None:
    link = "[task](#/task/a)"
    for below in (
        f"---\n{link}",
        f"***\n{link}",
        f"___\n{link}",
        f"> quote {link}",
        f"<div>\n{link}",
        f"===\n{link}",
    ):
        text = f"- [ ] a\n{below}\n"
        assert set_boxes(text, lambda _: True) == text, below
        # so a foreign tick of that box is a change an import takes
        ticked = text.replace("[ ]", "[x]")
        assert without_box_letters(text, lambda _: True) != without_box_letters(
            ticked, lambda _: True
        ), below
    text = f"- [ ] a\\\n  <u>b</u> {link}\n"  # formatting at the start of a line is not a block
    assert "[x]" in set_boxes(text, lambda _: True)
