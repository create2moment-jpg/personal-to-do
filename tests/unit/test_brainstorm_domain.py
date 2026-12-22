from ppos.domain.brainstorm import parse_ideas, parse_summary, parse_themes

TEXTS = {1: "Hire a van", 2: "Budget is 400 euros", 3: "Ask Ben"}


def test_themes_use_every_note_once_and_only_real_numbers() -> None:
    raw = (
        '<think>[1]</think>Sure! {"themes": [{"name": " People ", "notes": [3, "1", 99, true]},'
        '{"name": "Money", "notes": [2, 3]}, {"name": "people", "notes": ["[2]"]},'
        '{"name": "", "notes": [1]}, "x", {"name": "Empty", "notes": []}]} Good luck'
    )
    got = parse_themes(raw, set(TEXTS))
    assert got is not None and got.unknown == 1
    assert [(t.name, t.numbers) for t in got.themes] == [("People", [3, 1]), ("Money", [2])]
    assert parse_themes("I would group them by colour.", set(TEXTS)) is None
    assert parse_themes('{"themes": "none"}', set(TEXTS)) is None


def test_ideas_are_new_and_limited() -> None:
    raw = (
        '{"ideas": [{"text": "hire a VAN!", "from": [1]}, {"text": "Borrow a van", "from": [1, 7]},'
        '"Take the train", {"text": "borrow a van."}, {"text": "Third"}, {"text": 5}]}'
    )
    got = parse_ideas(raw, TEXTS, 2)
    assert got is not None
    assert [(i.text, i.numbers) for i in got] == [("Borrow a van", [1]), ("Take the train", [])]


def test_summary_points_need_real_notes() -> None:
    raw = (
        '```json\n[{"text": "The budget is 400 euros [2]", "from": 2},'
        '{"text": "The budget is 900 euros", "from": [2]}, {"text": "All agree", "from": []},'
        '{"text": "Mixed", "from": [1, 8]}]\n```'
    )
    got = parse_summary(raw, TEXTS)
    assert got is not None
    assert [(p.text, p.numbers) for p in got.points] == [
        ("The budget is 400 euros", [2]),
        ("The budget is 900 euros", [2]),
    ]
    assert got.points[0].flag is None and "900" in (got.points[1].flag or "")
    assert [t for t, _ in got.dropped] == ["All agree", "Mixed"]
