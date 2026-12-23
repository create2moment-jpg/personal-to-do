"""Notes the app wrote and writes again (1:1 prep, evidence pack): nothing of the owner's goes."""

from __future__ import annotations

from datetime import date, timedelta

import pytest

from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container
from ppos.domain.note_refresh import add_news, write
from tests.conftest import NOW

FRESH = [
    ("", "Prep for [[Ana]]."),
    ("Talking points", "- Roadmap\n- Budget"),
    ("Open follow-ups", "- [ ] Send Ana the plan"),
    ("Notes", ""),
]
MORE = [
    FRESH[0],
    ("Talking points", "- Roadmap\n- Budget\n- Hiring"),
    ("Open follow-ups", "- [ ] Send Ana the plan\n- [ ] Ask Ana about May"),
    FRESH[3],
]
OLD = write(FRESH)


def lines_of(body: str) -> list[str]:
    return [x.rstrip() for x in body.splitlines() if x.strip()]


def all_there(before: str, after: str) -> bool:
    """Every line of ``before`` is in ``after``, in the same order."""
    rest = iter(lines_of(after))
    return all(line in rest for line in lines_of(before))


MINE = "she said **yes**\n\n### Decisions\n\n- go\n"
EDITS = {
    "typed under Notes": OLD + "\n" + MINE,
    "formatted heading": OLD.replace("## Notes", "## **Notes**") + "\n" + MINE,
    "underlined heading": OLD.replace("## Notes", "## <u>Notes</u>") + "\n" + MINE,
    "renamed heading": OLD.replace("## Notes", "## What we said") + "\n" + MINE,
    "deleted heading": OLD.replace("## Notes", "") + "\n" + MINE,
    "doubled heading": OLD + "\n" + MINE + "\n## Notes\n\nmore of mine\n",
    "heading before the parts": "## Notes\n\nmine first\n\n" + OLD,
    "all headings gone": OLD.replace("## ", "") + "\n" + MINE,
    "generated headings renamed": OLD.replace("## Talking points", "## Topics") + MINE,
    "generated headings doubled": OLD + MINE + "\n## Open follow-ups\n\n- mine\n",
    "ticked": OLD.replace("- [ ] Send", "- [x] Send") + "\n" + MINE,
    "typed in the parts": OLD.replace("- Budget", "- Budget: she wants 10%\n  - why?")
    + "\n"
    + MINE,
    "open code block": OLD + "\n```\nmine, never closed\n",
    "front matter": "---\ntags: a\n---\n\n" + OLD + MINE,
    "windows lines": (OLD + "\n" + MINE).replace("\n", "\r\n"),
}


@pytest.mark.parametrize("name", EDITS)
def test_every_line_stays_and_only_news_is_added(name: str) -> None:
    body = EDITS[name]
    assert add_news(body, FRESH, [OLD]) == body or name == "typed in the parts"
    new = add_news(body, MORE, [OLD])
    assert all_there(body, new), new
    assert new.count("Ask Ana about May") == new.count("Hiring") == 1
    assert new.count("Send Ana the plan") == body.count("Send Ana the plan")
    assert add_news(new, MORE, [OLD, new]) == new  # nothing new: nothing changes
    if name == "front matter":
        assert new.startswith("---\ntags: a\n---\n")


def test_news_goes_to_the_end_of_its_part() -> None:
    body = EDITS["ticked"]
    assert add_news(body, MORE, [OLD]) == body.replace("- Budget", "- Budget\n- Hiring").replace(
        "- [x] Send Ana the plan", "- [x] Send Ana the plan\n- [ ] Ask Ana about May"
    )
    gone = body.replace("- [x] Send Ana the plan\n", "")  # taken out by the owner: it stays out
    assert "Send Ana" not in add_news(gone, MORE, [OLD])
    assert "May" in add_news(gone, MORE, [OLD])


CODE = "```\nrun --all\n\n# note\n```"
TABLE = "| Who | What |\n| --- | --- |\n| Ana | plan |"


@pytest.mark.parametrize("block", [CODE, TABLE])
def test_one_new_line_beside_a_table_or_code_comes_alone(block: str) -> None:
    def note(points: str) -> list[tuple[str, str]]:
        return [FRESH[0], ("Talking points", points), FRESH[3]]

    points = f"- Roadmap\n\n{block}\n\n- Budget"
    old = write(note(points))
    mine = old + "\nmine\n"
    assert add_news(mine, note(points), [old]) == mine
    new = add_news(mine, note(points + "\n- Hiring"), [old])
    assert new == mine.replace("- Budget", "- Budget\n- Hiring")
    # changed itself, it comes as a whole, and only it
    changed = block.replace("run --all", "run --one").replace("plan |", "budget |")
    new = add_news(mine, note(f"- Roadmap\n\n{changed}\n\n- Budget"), [old])
    assert all_there(mine, new) and changed in new and new.count("- Roadmap") == 1
    assert new.count("- Budget") == 1


def test_prep_note_keeps_what_was_typed_and_every_earlier_text(container: Container) -> None:
    c = container
    c.meetings.log_call("Chat", NOW - timedelta(days=2), 30, people=["Ana Lee"], note="Went well.")
    pid = c.people.all()[0].person.id
    first = c.people.prep_note(pid)
    assert c.people.prep_note(pid).version == first.version  # no news: no new version
    c.people.update(pid, "", "- Roadmap")
    fresh = c.people.prep_note(pid)  # only the app wrote in it: written again as a whole
    assert "- Roadmap" in fresh.body and "- \n" not in fresh.body
    mine = fresh.body.replace("## Notes", "## **Notes**") + "\nmy own words\n"
    c.notes.update(first.id, {"body": mine})
    c.tasks.create("Send Ana Lee the slides")
    c.people.update(pid, "", "- Roadmap\n- Budget")
    third = c.people.prep_note(pid)
    assert third.id == first.id and all_there(mine, third.body)
    assert "- Budget" in third.body and "- [ ] Send Ana Lee the slides" in third.body
    assert third.body.count("## ") == mine.count("## ")
    kept = {v.body for v in c.notes.versions(first.id)}
    assert {first.body, fresh.body, mine, third.body} <= kept
    # typed right after it was prepared again: still the owner's text, not the app's
    typed = third.body.replace("- [ ] Send Ana Lee", "- [x] Send Ana Lee") + "more\n"
    c.notes.update(first.id, {"body": typed})
    again = c.people.prep_note(pid)
    assert again.body == typed and len(c.notes.versions(first.id)) == len(kept) + 1


def test_text_typed_after_a_full_refresh_is_not_taken_for_the_apps(container: Container) -> None:
    c = container
    c.people.add("Ana Lee")
    pid = c.people.all()[0].person.id
    c.people.prep_note(pid)
    c.people.update(pid, "", "- Roadmap")
    note = c.people.prep_note(pid)
    c.notes.update(note.id, {"body": note.body + "\nmine\n"})
    c.people.update(pid, "", "- Roadmap\n- Budget")
    body = c.people.prep_note(pid).body
    assert "\nmine\n" in body and "- Budget" in body


def test_evidence_pack_and_objectives_keep_what_was_typed(container: Container) -> None:
    c = container
    e = c.career.add_expectation("L5", "Mentors engineers on code review")
    run = c.workflows.run("evidence_pack")
    c.workflows.apply(run.id, [a.id for a in run.actions if a.kind == "evidence_note"])
    [note] = [n for n in c.notes.find(NoteQuery()) if n.title.startswith("Evidence pack")]
    mine = c.notes.get(note.id).body + "\nmy own view\n"
    c.notes.update(note.id, {"body": mine})
    fact = c.facts.add_own(c.documents, "achievement", "Mentored two engineers", "Weekly.")
    c.career.link(e.id, fact.id)
    for _ in range(2):
        run = c.workflows.run("evidence_pack")
        c.workflows.apply(run.id, [a.id for a in run.actions if a.kind == "evidence_note"])
    body = c.notes.get(note.id).body
    assert all_there(mine, body) and body.count("- Mentored two engineers") == 1
    assert mine in {v.body for v in c.notes.versions(note.id)}


def test_objectives_typed_after_the_plan_was_made_stay(container: Container) -> None:
    c = container
    monday = date(2026, 11, 23)
    c.goals.create("Ship the search", "month", "2026-11")
    run = c.workflows.run("plan_week")
    [act] = [a for a in run.actions if a.kind == "set_objectives"]
    c.weeks.update_plan(monday, {"objectives": [{"text": "My own", "done": True}]})
    c.workflows.apply(run.id, [act.id])
    now = c.weeks.view(date.fromisoformat(act.params["week_start"])).plan.objectives
    assert (now[0].text, now[0].done) == ("My own", True)
    assert [o.text for o in now][1:] == act.params["objectives"][:2]


def test_objectives_that_do_not_fit_are_said(container: Container) -> None:
    c = container
    for title in ("Ship the search", "Write the guide"):
        c.goals.create(title, "month", "2026-11")

    def applied(mine: list[str]) -> tuple[str, list[str]]:
        c.weeks.update_plan(date(2026, 11, 23), {"objectives": []})
        run = c.workflows.run("plan_week")
        [act] = [a for a in run.actions if a.kind == "set_objectives"]
        monday = date.fromisoformat(act.params["week_start"])
        c.weeks.update_plan(monday, {"objectives": [{"text": t} for t in mine]})
        before = len(run.notes)
        run = c.workflows.apply(run.id, [act.id])
        assert c.workflows.get(run.id).notes == run.notes
        c.weeks.update_plan(monday, {"objectives": []})
        return next(a.outcome or "" for a in run.actions if a.id == act.id), run.notes[before:]

    assert applied(["One"]) == ("applied", [])
    outcome, said = applied(["One", "Two"])
    assert outcome == "applied" and len(said) == 1 and "left out: " in said[0]
    outcome, said = applied(["One", "Two", "Three"])
    assert outcome.startswith("failed: the week already has 3 objectives") and said == []


def test_save_a_version_keeps_the_label_of_the_apps_text(container: Container) -> None:
    c = container
    c.people.add("Ana Lee")
    pid = c.people.all()[0].person.id
    note = c.people.prep_note(pid)
    for _ in range(2):  # within the editing window, and after it was closed
        c.notes.update(note.id, {}, force_snapshot=True, reason="saved")
    assert [v.reason for v in c.notes.versions(note.id)].count("prepared") == 1
    c.people.update(pid, "", "- Roadmap")  # still the app's own text: written again as a whole
    again = c.people.prep_note(pid)
    assert again.version > note.version and "- \n" not in again.body


def test_a_note_the_owner_made_or_imported_is_never_written_again(container: Container) -> None:
    c = container
    c.people.add("Ana Lee")
    pid = c.people.all()[0].person.id
    made = c.people.prep_note(pid)
    c.notes.delete(made.id)
    # the same title, with the owner's text from its first moment (also what an import makes)
    mine = made.body + "\nmy own words\n"
    own = c.notes.create(title=made.title, body=mine, kind=made.kind)
    c.people.update(pid, "", "- Roadmap")
    after = c.people.prep_note(pid)
    assert after.id == own.id and all_there(mine, after.body) and "- Roadmap" in after.body
    assert mine in {v.body for v in c.notes.versions(own.id)}


def test_typing_never_goes_into_a_version_the_app_wrote(container: Container) -> None:
    c = container
    c.people.add("Ana Lee")
    pid = c.people.all()[0].person.id
    c.people.prep_note(pid)
    for point in ("- Roadmap", "- Roadmap\n- Budget"):
        c.people.update(pid, "", point)
        note = c.people.prep_note(pid)  # each time the first save after it, in the same moment
        typed = note.body + f"\nmine {len(point)}\n"
        c.notes.update(note.id, {"body": typed})
        texts = {v.body: v.reason for v in c.notes.versions(note.id)}
        assert note.body in texts and texts[typed] == "autosave"
    c.people.update(pid, "", "- Roadmap\n- Budget\n- May")
    body = c.people.prep_note(pid).body
    assert "mine 9" in body and "mine 18" in body and "- May" in body


def test_front_matter_up_to_the_very_end_of_a_note_stays() -> None:
    body = "---\ntags: a\n---"
    assert add_news(body, MORE, []).startswith(body + "\n")


def test_a_line_typed_while_the_note_was_locked_stays(container: Container) -> None:
    c = container
    c.people.add("Ana Lee")
    pid = c.people.all()[0].person.id
    note = c.people.prep_note(pid)
    c.locks.setup("correct horse battery")
    c.notes.lock(note.id)
    c.notes.update(note.id, {"body": note.body + "\nmine\n"})
    c.notes.remove_lock(note.id)
    assert {note.body, note.body + "\nmine\n"} <= {v.body for v in c.notes.versions(note.id)}
    c.people.update(pid, "", "- Roadmap")
    after = c.people.prep_note(pid)
    assert after.id == note.id and "\nmine\n" in after.body and "- Roadmap" in after.body
