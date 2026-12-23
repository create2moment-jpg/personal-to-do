from ppos.domain.note_line import as_line, log_text, place, split_target, take_out, to_rest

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


def test_taking_the_line_out_again() -> None:
    assert take_out("- a\n- z\n- b\n", "- z", 4) == "- a\n- b\n"
    assert take_out("a\n\n- z\n\nb\n", "- z", 3) == "a\n\nb\n"
    assert take_out("a\n\n- z", "- z", 3) == "a"
    assert take_out("- z\nmid\n- z\n", "- z", 9) == "- z\nmid\n"
    assert take_out("- z and more\n", "- z", 0) is None
