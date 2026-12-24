"""Whatever the model was shown, nothing that is saved holds a stand-in or a locked title.

Every call whose answer can become saved text, with a model that writes back every word it was
shown, and then everything it proposed is taken. All data made up."""

# ruff: noqa: F811 -- the imported fixture is also the name of the argument

from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Callable
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.integration.test_ask import Model, _events, _lock_on, _note, _now, _task
from tests.integration.test_locked_names_to_model import _board, model  # noqa: F401

NAME = "Papagei Fusion"
MISSING = "[[Zebra Later]]"  # a link to a note that is not written yet


def _data(prompt: str) -> list[str]:
    """The lines of data in a prompt."""
    blocks = re.findall(r"<<<\n(.*?)\n>>>", prompt, re.S)
    return [x for b in blocks or [prompt] for x in b.splitlines() if x.strip()]


def _numbered(prompt: str) -> list[tuple[int, str]]:
    return [(int(n), t) for n, t in re.findall(r"^\[(\d+)\] (.*)$", prompt, re.M)]


def _said(prompt: str) -> list[str]:
    return [x for x in _data(prompt) if "Zed" in x or "Zebra" in x or "⟦" in x]


class Run:
    def __init__(self, client: TestClient, model: Model, locked: bool) -> None:
        self.client, self.model, self.locked = client, model, locked
        self.say = f"Zed {MISSING}" + (f" and {NAME}" if locked else "")
        _lock_on(client)
        if locked:
            note = _note(client, NAME, "x")
            assert client.post(f"/api/notes/{note}/lock").status_code == 200

    def post(self, path: str, body: Any = None) -> Any:
        r = self.client.post(path, json=body if body is not None else {})
        assert r.status_code < 300 or r.status_code in (422, 502), r.text
        return r.json() if r.status_code < 300 else None

    def saved(self) -> set[tuple[str, str]]:
        """Every text the database holds."""
        home = Path(self.client.app.state.container.settings.local_data_dir)  # type: ignore[attr-defined]
        out: set[tuple[str, str]] = set()
        for path in (home / "db").glob("*.sqlite3"):
            db = sqlite3.connect(path)
            for (table,) in db.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND sql NOT LIKE '%VIRTUAL%'"
            ):
                if table.startswith("sqlite_") or "search" in table or "embedding" in table:
                    continue
                rows = db.execute(f'SELECT * FROM "{table}"')
                names = [f"{table}.{c[0]}" for c in rows.description]
                for row in rows:
                    out |= {(n, v) for n, v in zip(names, row, strict=True) if isinstance(v, str)}
            db.close()
        assert out
        return out


# -- one function per call: it makes the call and takes all that was proposed ---------------
def _apply_steps(run: Run, events: list[dict[str, Any]]) -> None:
    last = events[-1]
    assert last["type"] == "steps", last
    assert "⟦" not in json.dumps(last, ensure_ascii=False)
    keep = ("kind", "title", "day", "priority", "task_id", "body", "note_id", "position",
            "digest", "rev", "was")  # fmt: skip
    steps = [{k: v for k, v in s.items() if k in keep and v is not None} for s in last["steps"]]
    if steps:
        run.post("/api/ask/apply", {"steps": steps, "key": last["key"]})


def ask_question(run: Run) -> None:
    _task(run.client, f"Send {run.say}")
    run.model.says = ["LOOK tasks open", lambda p: "ANSWER\n" + "\n".join(_said(p))]
    events = _events(run.client, "question", {"question": "what is open?"})
    assert "⟦" not in json.dumps(events, ensure_ascii=False)


def ask_old(run: Run) -> None:
    _note(run.client, "Loose", f"rain Zed {run.say}")
    run.model.says = [lambda p: "\n".join(_said(p))]
    got = run.post("/api/assistant/ask", {"question": "rain"})
    assert "⟦" not in got["text"]


def prepare_week(run: Run) -> None:
    _task(run.client, f"Send {run.say}")
    run.model.says = [
        lambda p: "\n".join(
            f"DAY {ref} {day} | {title}"
            for (ref, title), day in zip(
                re.findall(r"^(T\d+) (.*)$", p, re.M),
                re.findall(r"^\w{3} ([\d-]+):", p, re.M),
                strict=False,
            )
        )
    ]
    _apply_steps(run, _events(run.client, "prepare", {"job": "week"}))


def _copy(prompt: str) -> str:
    words = _said(prompt)
    return "\n".join(
        [f"NOTE Preparation: {words[0]}", *(f"- {w}" for w in words)]
        + [f"TASK do {w.replace('|', ' ')} | -" for w in words]
    )


def prepare_meeting(run: Run) -> None:
    meeting = run.post(
        "/api/meetings",
        {"title": f"Zed sync {run.say}", "start_at": _now(run.client).isoformat(), "minutes": 30},
    )["id"]
    run.model.says = [_copy]
    _apply_steps(run, _events(run.client, "prepare", {"job": "meeting", "meeting_id": meeting}))


def prepare_notes(run: Run) -> None:
    note = _note(run.client, "Loose", f"Zed talk {run.say}")
    run.model.says = [_copy]
    _apply_steps(run, _events(run.client, "prepare", {"job": "notes", "note_ids": [note]}))


def plan_day(run: Run) -> None:
    today = _now(run.client).date().isoformat()
    task = _task(run.client, f"Send {run.say}", scheduled_date=today)
    run.model.says = [lambda p: json.dumps({"top": [{"id": task, "reason": " ".join(_said(p))}]})]
    got = run.post("/api/assistant/plan-day", {"day": today})
    assert "⟦" not in json.dumps(got, ensure_ascii=False)
    run.post("/api/assistant/plan-day/apply", {"day": today, "top": [task]})


def review(run: Run) -> None:
    task = _task(run.client, f"Send {run.say}", scheduled_date=_now(run.client).date().isoformat())
    run.client.patch(f"/api/tasks/{task}", json={"status": "done"})
    _task_two = _task(run.client, "Zed plain", scheduled_date=_now(run.client).date().isoformat())
    run.client.patch(f"/api/tasks/{_task_two}", json={"status": "done"})
    monday = _now(run.client).date() - timedelta(days=_now(run.client).date().weekday())
    made = run.post("/api/reviews", {"kind": "week", "period": monday.isoformat()})
    if made is None:
        made = run.post("/api/reviews", {"kind": "month", "period": monday.isoformat()[:7]})
    run.model.says = [
        lambda p: json.dumps(
            {"highlights": [f"{t} [{c}]" for c, t in re.findall(r"^\[(\w+)\] (.*)$", p, re.M)]}
        )
    ]
    got = run.post(f"/api/reviews/{made['id']}/draft")
    lines = got["sections"].get("highlights", [])
    assert lines and got["locked"] == (1 if run.locked else 0)
    r = run.client.patch(f"/api/reviews/{made['id']}", json={"highlights": "\n".join(lines)})
    assert r.status_code == 200, r.text


def _brainstorm(run: Run, what: str, say: Callable[[list[tuple[int, str]]], Any]) -> Any:
    board = _board(run.client, f"Zed one {run.say}", "Zed two", "Zed three")
    run.model.says = [lambda p: json.dumps(say(_numbered(p)))]
    got = run.post(f"/api/boards/{board}/brainstorm/{what}")
    assert got["locked"] >= 1 if run.locked else got["locked"] == 0, got
    return board, got


def themes(run: Run) -> None:
    board, got = _brainstorm(
        run, "themes", lambda rows: {"themes": [{"name": t, "notes": [n]} for n, t in rows]}
    )
    run.post(
        f"/api/boards/{board}/outcomes/themes",
        {
            "key": "k" * 12,
            "themes": [{"name": t["name"], "item_ids": t["item_ids"]} for t in got["themes"]],
        },
    )


def ideas(run: Run) -> None:
    board, got = _brainstorm(
        run, "ideas", lambda rows: {"ideas": [{"text": f"also {t}", "from": [n]} for n, t in rows]}
    )
    run.post(
        f"/api/boards/{board}/outcomes/ideas",
        {"key": "k" * 12, "ideas": [i["text"] for i in got["ideas"]]},
    )


def summary(run: Run) -> None:
    board, got = _brainstorm(
        run, "summary", lambda rows: {"points": [{"text": t, "from": [n]} for n, t in rows]}
    )
    points = [{"text": p["text"], "item_ids": p["item_ids"]} for p in got["points"]]
    made = run.post(
        f"/api/boards/{board}/outcomes/summary",
        {"key": "k" * 12, "title": got["title"], "points": points},
    )
    assert made is not None


def _draw(run: Run, path: str, body: dict[str, Any], say: Callable[[str], str]) -> None:
    board = _board(run.client, body["current"])
    run.model.says = [say]
    got = run.post(f"/api/boards/{board}/diagram/{path}", body)
    assert got is not None
    texts = [got["text"]] if path == "draft" else [p["text"] for p in got["proposals"]]
    item = {"id": "d", "kind": "sticky", "x": 0, "y": 300, "w": 90, "h": 90, "text": texts[0]}
    assert (
        run.client.post(f"/api/boards/{board}/changes", json={"upserts": [item]}).status_code == 200
    )


def _echo(prompt: str) -> str:
    return "\n".join(x for x in prompt.splitlines() if "->" in x and "Zed" in x)


def draw(run: Run) -> None:
    body = {"wish": "tidy it", "current": f"Zed -> {run.say}\nZed -> Done"}
    _draw(run, "draft", body, _echo)


def draw_suggest(run: Run) -> None:
    body = {"current": f"Zed -> {run.say}\nZed -> Done"}
    _draw(run, "suggest", body, lambda p: "=== Another way\n" + _echo(p) + "\nDone -> Zed")


def minutes(run: Run) -> None:
    meeting = run.post(
        "/api/meetings",
        {"title": f"Zed sync {run.say}", "start_at": _now(run.client).isoformat(), "minutes": 30},
    )["id"]
    note = run.post(f"/api/meetings/{meeting}/note")["note_id"]
    body = f"We talked about Zed rain.\nWe talked about {run.say} too."
    run.client.patch(f"/api/notes/{note}", json={"body": body})
    run.model.says = [lambda p: "\n".join(f"- {t} [{n}]" for n, t in _numbered(p))]
    got = run.post(f"/api/notes/{note}/minutes/summary")
    assert got["lines"] and (got["locked"] >= 1) == run.locked, got
    _note(run.client, "Minutes kept", "\n".join(x["text"] for x in got["lines"]))


def tidy(run: Run) -> None:
    run.post("/api/projects", {"name": "Zed"})
    note = _note(run.client, "Loose", f"Zed {run.say}")
    run.model.says = [lambda p: "PLACE: 1\nTAGS: zed, " + ", ".join(re.findall(r"⟦[^⟧]*⟧", p))]
    got = run.post(f"/api/notes/tidy/{note}/model")
    assert "⟦" not in json.dumps(got, ensure_ascii=False)
    if run.locked:
        assert any("left out" in w for w in got["why"]), got
    r = run.client.patch(
        f"/api/notes/{note}", json={"body": " ".join(f"#{t}" for t in got["tags"])}
    )
    assert r.status_code == 200, r.text


CALLS = [
    ask_question, ask_old, prepare_week, prepare_meeting, prepare_notes, plan_day, review,
    themes, ideas, summary, draw, draw_suggest, minutes, tidy,
]  # fmt: skip


@pytest.mark.parametrize("locked", [False, True], ids=["nothing_locked", "locked"])
@pytest.mark.parametrize("call", CALLS, ids=lambda c: c.__name__)
def test_nothing_saved_holds_a_stand_in(
    client: TestClient,
    model: Model,
    call: Callable[[Run], None],
    locked: bool,
) -> None:
    run = Run(client, model, locked)
    real = run.post
    before: set[tuple[str, str]] = set()

    def post(path: str, body: Any = None) -> Any:
        # what was there before the first model call is the person's own
        if not model.sent:
            before.clear()
        return real(path, body)

    run.post = post  # type: ignore[method-assign]
    own = model.generate

    def generate(system: str, prompt: str, **more: Any) -> Any:
        if not model.sent:
            before.update(run.saved())
        return own(system, prompt, **more)

    model.generate = generate  # type: ignore[method-assign]
    call(run)
    assert model.sent
    sent = "\n".join(model.sent)
    assert NAME not in sent
    if not locked:
        assert "(locked)" not in sent and "⟦" not in sent, sent
        assert "Zebra Later" in sent, sent
    for where, value in run.saved() - before:
        assert "⟦" not in value and "(locked)" not in value and "\\u27e6" not in value, value
        # a row the person wrote may be saved again as it was, never put together anew
        if locked and NAME in value:
            assert any(value in old or _own(value, old) for _, old in before), (where, value)


def _own(value: str, old: str) -> bool:
    """The person's own line, carried into another place as it was (a board's search text)."""
    return all(line.strip() in old for line in value.splitlines() if NAME in line)


def test_a_title_of_only_unseen_signs_is_empty(client: TestClient) -> None:
    assert client.post("/api/tasks", json={"title": "\u200b\u200d"}).status_code == 422
    note = client.post("/api/notes", json={"title": "\u200b", "body": "x"}).json()
    assert note["title"] == "Untitled"


def test_a_drawing_keeps_the_persons_own_words(client: TestClient, model: Model) -> None:
    Run(client, model, True)
    board = _board(client, "x")
    current = f"Hidden1 -> {NAME}\nHidden10 -> Papagei\nFusion -> {NAME}"
    model.says = [lambda p: current.replace(NAME, "⟦¤1⟧")]
    r = client.post(f"/api/boards/{board}/diagram/draft", json={"wish": "keep", "current": current})
    assert r.status_code == 200 and r.json()["text"] == current, r.text
    sent = model.sent[-1]
    assert NAME not in sent and "Hidden1 -> " in sent and "Papagei\nFusion" in sent, sent


def test_the_number_of_a_stand_in_is_no_source(client: TestClient, model: Model) -> None:
    run = Run(client, model, False)
    for n in range(1, 6):  # five locked titles: one of them is number 5
        note = _note(client, f"Zz{n} Falcon{'x' * n}", "x")
        assert client.post(f"/api/notes/{note}/lock").status_code == 200
    today = _now(client).date().isoformat()
    task = _task(client, "Send Zed and Zz5 Falconxxxxx", scheduled_date=today)
    client.patch(f"/api/tasks/{task}", json={"status": "done"})
    monday = _now(client).date() - timedelta(days=_now(client).date().weekday())
    number: list[str] = []

    def say(prompt: str) -> str:
        code, text = re.findall(r"^\[(\w+)\] (.*Send Zed.*)$", prompt, re.M)[0]
        number.extend(re.findall(r"⟦¤(\d+)⟧", text))
        return json.dumps({"highlights": [f"Sent {number[0]} parcels [{code}]"]})

    model.says = [say]
    got = run.post(f"/api/reviews/week/{monday.isoformat()}/draft")
    (line,) = got["sections"]["highlights"]
    assert number and "Number not found" in got["flags"].get(line, ""), got


CHANGED = ["[¤{n}]", "(¤{n})", "¤{n}", "⟦{n}⟧", "【¤{n}】", "⟦**¤{n}**⟧", "[ ¤ {n} ]"]


@pytest.mark.parametrize("form", CHANGED)
def test_a_stand_in_the_model_changed_a_little_is_still_one(
    client: TestClient, model: Model, form: str
) -> None:
    run = Run(client, model, True)
    board = _board(client, f"Zed one {NAME}", "Zed two")
    said = f"ask {form.format(n=1)} again"
    model.says = [json.dumps({"ideas": [{"text": said}, {"text": "Zed three"}]})]
    got = run.post(f"/api/boards/{board}/brainstorm/ideas")
    assert [i["text"] for i in got["ideas"]] == ["Zed three"] and got["locked"] == 1, got


def test_the_persons_own_signs_are_left_alone(client: TestClient, model: Model) -> None:
    run = Run(client, model, True)
    current = f"Pay (¤1) -> ⟦1⟧\n¤1 -> {NAME}"
    board = _board(client, current)
    model.says = [lambda p: current.replace(NAME, "[¤1]")]
    got = run.post(f"/api/boards/{board}/diagram/draft", {"wish": "keep", "current": current})
    assert got["text"].startswith("Pay (¤1) -> ⟦1⟧\n¤1 -> "), got
    assert "[¤1]" not in got["text"], got  # the model's changed one is caught


def test_nothing_locked_and_such_signs_are_just_words(client: TestClient, model: Model) -> None:
    run = Run(client, model, False)
    board = _board(client, "Zed one", "Zed two")
    model.says = [json.dumps({"ideas": [{"text": "cost ¤1 and [¤2]"}]})]
    got = run.post(f"/api/boards/{board}/brainstorm/ideas")
    assert [i["text"] for i in got["ideas"]] == ["cost ¤1 and [¤2]"], got


def test_the_owners_saves_and_locking_are_never_refused(client: TestClient) -> None:
    _lock_on(client)
    odd = "a ⟦¤1⟧ b"
    note = _note(client, odd, odd)
    assert client.post(f"/api/notes/{note}/lock").status_code == 200
    _task(client, odd)
    board = _board(client, odd, "plain")
    for locked in (True, False):
        how = client.post if locked else client.delete
        r = how(f"/api/boards/{board}/lock")
        assert r.status_code == 200, r.text


def test_an_approved_proposal_holding_a_stand_in_is_refused(client: TestClient) -> None:
    board = _board(client, "Zed")
    r = client.post(
        f"/api/boards/{board}/outcomes/ideas", json={"key": "k" * 12, "ideas": ["a ⟦¤1⟧"]}
    )
    assert r.status_code == 422, r.text


def test_the_weekly_workflow_says_what_it_left_out(client: TestClient, model: Model) -> None:
    run = Run(client, model, True)
    today = _now(client).date().isoformat()
    task = _task(client, f"Send {run.say}", scheduled_date=today)
    client.patch(f"/api/tasks/{task}", json={"status": "done"})
    model.says = [
        lambda p: json.dumps(
            {"learnings": [f"{t} [{c}]" for c, t in re.findall(r"^\[(\w+)\] (.*)$", p, re.M)]}
        )
    ]
    c = client.app.state.container  # type: ignore[attr-defined]
    got = c.workflows._week_review({"day": today})
    assert any("left out" in n and "locked" in n for n in got.notes), got.notes


@pytest.mark.parametrize(
    ("said", "want"),
    [
        ("A -> ⟦¤1", "A -> {name}"),
        ("A -> ¤1⟧", "A -> {name}"),
        ("⟦1 -> B", "{name} -> B"),
        ("A -> 【¤1", "A -> {name}"),
    ],
)
def test_half_a_stand_in_leaves_no_bracket_behind(
    client: TestClient, model: Model, said: str, want: str
) -> None:
    Run(client, model, True)
    current = f"A -> {NAME}\n{NAME} -> B"
    board = _board(client, current)
    model.says = [said]
    r = client.post(f"/api/boards/{board}/diagram/draft", json={"wish": "w", "current": current})
    assert r.status_code == 200 and r.json()["text"] == want.format(name=NAME), r.text


@pytest.mark.parametrize("locked", [False, True], ids=["nothing_locked", "locked"])
def test_own_text_that_looks_like_an_escape_stays_readable(
    client: TestClient, model: Model, locked: bool
) -> None:
    run = Run(client, model, locked)
    own = r"Zed writes \u27e6 and \u00a41 in code"
    board = _board(client, own, f"Zed two {run.say}")
    model.says = [lambda p: json.dumps({"ideas": [{"text": f"also {own}"}]})]
    got = run.post(f"/api/boards/{board}/brainstorm/ideas")
    assert got and [i["text"] for i in got["ideas"]] == [f"also {own}"], got
