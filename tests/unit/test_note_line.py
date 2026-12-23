from ppos.domain.note_line import (
    Spot,
    as_line,
    log_text,
    place,
    place_at,
    split_target,
    take_out,
    to_rest,
)

TITLES = ["Project", "Project: Alpha", "Alpha #1", "Calls"]
HEADS = {"calls": ["Open: today", "Done"], "project: alpha": ["Notes"]}


def test_the_two_signs() -> None:
    assert log_text("log: rang the bank") == "rang the bank"
    assert log_text("LOG : x") == "x"
    assert log_text("logbook: x") is None
    assert to_rest("> Calls: x") == "Calls: x"
    assert to_rest("a > b") is None


def test_the_longest_title_and_heading_win() -> None:
    t = split_target("project: alpha: ship it", TITLES, HEADS)
    assert (t.title, t.heading, t.text, t.known) == ("Project: Alpha", None, "ship it", True)
    t = split_target("Project: beta", TITLES, HEADS)
    assert (t.title, t.text) == ("Project", "beta")
    t = split_target("Alpha #1: x", TITLES, HEADS)
    assert (t.title, t.heading, t.text) == ("Alpha #1", None, "x")
    t = split_target("Calls #open: today: ring Ana", TITLES, HEADS)
    assert (t.heading, t.text) == ("Open: today", "ring Ana")
    t = split_target("Calls #Later: ring", TITLES, HEADS)
    assert (t.heading, t.text) == ("Later", "ring")


def test_a_note_that_is_not_there_and_a_half_typed_one() -> None:
    t = split_target("Shopping #Food: milk", TITLES, HEADS)
    assert (t.title, t.heading, t.text, t.known) == ("Shopping", "Food", "milk", False)
    assert split_target("Cal", TITLES, HEADS).text is None
    assert split_target("Calls", TITLES, HEADS).text is None
    # a longer word is not the note
    assert split_target("Callsign: x", TITLES, HEADS).known is False


def test_the_line() -> None:
    assert as_line("ring  Ana\n now", "09:05") == "- 09:05 ring Ana now"
    assert as_line("[ ] buy milk", "09:05") == "- [ ] 09:05 buy milk"
    assert as_line("[x] done") == "- [x] done"
    assert as_line("- already") == "- already"


def test_first_and_last() -> None:
    body = "intro\n\n## Log\n\n- a\n\n## Next\n\ntext\n"
    assert place(body, "- z", 0, False) == "intro\n\n## Log\n\n- a\n- z\n\n## Next\n\ntext\n"
    assert place(body, "- z", 0, True) == "intro\n\n## Log\n\n- z\n- a\n\n## Next\n\ntext\n"
    assert place(body, "- z", None, False).endswith("text\n\n- z\n")
    assert place(body, "- z", None, True).startswith("- z\n\nintro\n")
    assert place("", "- z", None, False) == "- z"
    assert place("", "- z", None, True) == "- z"
    assert place("## Log\n", "- z", 0, True) == "## Log\n\n- z\n"
    assert place("Log\n---\n- a\n", "- z", 0, True) == "Log\n---\n\n- z\n- a\n"
    assert place("a\r\n", "- z", None, True) == "- z\r\n\r\na\r\n"
    assert place("a\n", "- z", None, False, "Log") == "a\n\n## Log\n\n- z\n"


def test_links_stay_links_and_an_open_comment_stays_words() -> None:
    assert as_line("[x](url) read") == "- [x](url) read"
    assert as_line("[](u)") == "- [](u)"
    assert as_line("[] buy") == "- [ ] buy"
    assert as_line("<!-- x", "09:00") == "- 09:00 &lt;!-- x"
    assert as_line("a <!-- b --> c") == "- a <!-- b --> c"
    assert as_line("``` y") == "- \\``` y"
    body = place("## A\n\ntext\n", as_line("<!-- x"), 0, True)
    assert place(body, "- next", 0, False).endswith("- next\n")


def test_where_the_line_was_written() -> None:
    for body, under, first in (("- z\n", None, False), ("## A\n\n- z\n", 0, True)):
        new, at = place_at(body, "- z", under, first)
        assert new[at : at + 3] == "- z" and new.count("- z") == 2
        assert at == (new.index("- z") if first else new.rindex("- z"))


def test_taking_the_line_out_again() -> None:
    def out(body: str, at: int) -> str | None:
        return take_out(body, "- z", Spot.of(body, "- z", at))

    assert out("- a\n- z\n- b\n", 4) == "- a\n- b\n"
    assert out("a\n\n- z\n\nb\n", 3) == "a\n\nb\n"
    assert out("a\n\n- z", 3) == "a"
    assert out("- z\nmid\n- z\n", 8) == "- z\nmid\n"
    spot = Spot.of("- z\nmid\n- z\n", "- z", 8)
    assert take_out("typed\n- z\nmid\n- z\n", "- z", spot) is None
    assert take_out("- z\nmid\n", "- z", spot) is None
    assert take_out("- z and more\n", "- z", Spot.of("- z\n", "- z", 0)) is None
