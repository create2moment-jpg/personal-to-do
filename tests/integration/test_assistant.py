import importlib.util
import threading
from collections.abc import Iterator
from datetime import timedelta
from http.server import ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from ppos.ai.provider import AIUnavailableError
from ppos.ai.runtime import LLMConfig
from ppos.bootstrap import Container, build_container
from ppos.domain.assistant import check_answer, parse_day_plan, rrf
from ppos.domain.notes import NoteKind
from ppos.domain.tasks import Priority
from ppos.infrastructure.config import Settings
from ppos.infrastructure.jobs import InlineJobRunner
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ValidationError

_spec = importlib.util.spec_from_file_location(
    "fake_llm", Path(__file__).parents[2] / "scripts" / "fake_llm.py"
)
assert _spec and _spec.loader
fake_llm = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(fake_llm)


class Quiet(fake_llm.Handler):  # type: ignore[name-defined, misc]
    def log_message(self, *args: object) -> None:
        pass


@pytest.fixture
def server() -> Iterator[str]:
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_port}/v1"
    srv.shutdown()


@pytest.fixture
def c(settings: Settings, clock: FixedClock) -> Container:
    return build_container(settings, clock, jobs=InlineJobRunner())


def _seed(c: Container) -> None:
    c.notes.create(
        title="Pairing with Ana",
        body="I mentored Ana through her first design review in October.",
        kind=NoteKind.GENERAL,
    )
    c.notes.create(
        title="Retro",
        body="The ADR for hybrid retrieval is still in progress.",
        kind=NoteKind.GENERAL,
    )


def test_domain_helpers() -> None:
    assert next(k for k, _ in rrf([["a", "b"], ["b", "c"]])) == "b"
    chk = check_answer("Yes [1]. Also [3] and [1].", 2)
    assert chk.cited == [1] and chk.invalid == [3]
    assert check_answer("No citations", 2).cited == []
    plan, dropped = parse_day_plan(
        '{"top": [{"id": "a", "why": "x"}, "zzz", "b", "c", "d"], "note": "n"}',
        {"a", "b", "c", "d"},
    )
    assert plan.top == ["a", "b", "c"] and dropped == ["zzz"] and plan.reasons["a"] == "x"


def test_keyword_search_works_without_ai(c: Container) -> None:
    _seed(c)
    sources, semantic = c.assistant.search("design review")
    assert sources[0].title == "Pairing with Ana" and sources[0].via == ["keyword"] and not semantic
    assert sources[0].link.startswith("notes/")
    with pytest.raises(AIUnavailableError):
        c.assistant.ask("Who did I mentor?")
    assert c.assistant.status().model == ""


def test_meaning_search_ask_and_plan(c: Container, server: str) -> None:
    _seed(c)
    c.ai.apply(LLMConfig(enabled=True, base_url=server, embedding_model="fake-embed"))
    assert c.assistant.index() >= 2
    assert c.assistant.index() == 0  # unchanged items are not embedded again
    st = c.assistant.status()
    assert st.model == "fake-embed" and st.indexed == st.total

    # "coaching" never appears in the note — only search by meaning finds it
    sources, semantic = c.assistant.search("coaching juniors")
    assert (
        semantic
        and sources
        and sources[0].title == "Pairing with Ana"
        and "meaning" in sources[0].via
    )

    answer = c.assistant.ask("Who did I mentor in October?")
    assert answer.attention == 0 and answer.cited == [1] and answer.sources[0].n == 1
    assert "[1]" in answer.text and answer.model == "fake-llm"

    t1 = c.tasks.create(
        "Draft the ADR", scheduled_date=c.clock.today(), priority=Priority.P1, estimate_minutes=90
    )
    t2 = c.tasks.create("Review PR #482", scheduled_date=c.clock.today(), estimate_minutes=30)
    proposal = c.assistant.plan_day()
    assert set(proposal.plan.top) <= {t1.id, t2.id} and proposal.dropped == ["not-a-real-task"]
    assert c.days.today_view().plan.top_priority_ids == []  # nothing changes until approved
    c.assistant.apply_plan(c.clock.today(), proposal.plan.top)
    assert c.days.today_view().plan.top_priority_ids == proposal.plan.top


def test_assistant_api(client: TestClient) -> None:
    client.post(
        "/api/notes",
        json={"title": "Budget", "body": "Q1 budget approved for two GPUs", "kind": "general"},
    )
    st = client.get("/api/assistant/status").json()
    assert st["model"] == "" and st["ai"] is False
    r = client.get("/api/assistant/search", params={"q": "GPU budget"}).json()
    assert r["sources"][0]["title"] == "Budget" and r["semantic"] is False
    assert (
        client.post("/api/assistant/ask", json={"question": "What was approved?"}).status_code
        == 503
    )
    assert client.post("/api/assistant/index").status_code == 422
    assert (
        client.post(
            "/api/assistant/plan-day/apply", json={"day": "2026-11-24", "top": ["x"]}
        ).status_code
        == 422
    )


def test_questions_still_match_keywords(c: Container) -> None:
    _seed(c)
    sources, _ = c.assistant.search("What did I decide about hybrid retrieval?")
    assert sources and sources[0].title == "Retro" and "keyword" in sources[0].via
    from ppos.domain.assistant import keyword_terms

    assert keyword_terms("What did I decide about the ADR for hybrid retrieval?") == [
        "adr",
        "hybrid",
        "retrieval",
    ]


def test_note_rewrite(c: Container, server: str) -> None:
    with pytest.raises(AIUnavailableError):
        c.assistant.rewrite("some text", "clearer")
    c.ai.apply(LLMConfig(enabled=True, base_url=server))
    r = c.assistant.rewrite(
        "we basically shipped the 2 benchmarks.\n- [ ] really follow up", "clearer"
    )
    assert r.text == "We shipped the 2 benchmarks.\n- [ ] follow up" and r.new_numbers == []
    with pytest.raises(ValidationError):
        c.assistant.rewrite("x", "poetic")


def test_rewrite_flags_invented_numbers(c: Container, clock: FixedClock) -> None:
    from ppos.application.assistant import AssistantService

    def fake(path: str, values: dict[str, str]) -> tuple[str, str, str, int]:
        return ("We grew usage by 40% across 3 teams.", "m", "t", 1)

    class On:  # a stand-in AI runtime that reports itself as enabled
        name = "openai_compatible"
        embedding_model = ""

    svc = AssistantService(
        c.uow,
        clock,
        On(),
        fake,
        InlineJobRunner(),
        c.days,
        lambda: ZoneInfo("UTC"),
    )  # type: ignore[arg-type]
    r = svc.rewrite("Usage grew across 3 teams.", "professional")
    assert r.new_numbers == ["40"]


def test_rewrite_api(client: TestClient) -> None:
    styles = client.get("/api/assistant/rewrite-styles").json()
    assert set(styles) == {"clearer", "shorter", "structure", "grammar", "professional"}
    assert (
        client.post(
            "/api/assistant/rewrite", json={"text": "hi there", "style": "clearer"}
        ).status_code
        == 503
    )


def test_ai_capture_proposes_a_line(c: Container, server: str) -> None:
    with pytest.raises(AIUnavailableError):
        c.assistant.capture_line("remind me to call Ana tomorrow")
    c.ai.apply(LLMConfig(enabled=True, base_url=server))
    line, model = c.assistant.capture_line(
        "Remind me to send the deck to Priya tomorrow, takes half an hour"
    )
    assert line == "Send the deck to Priya @tomorrow ~30m" and model == "fake-llm"
    parsed, _ = c.capture.preview(line)
    assert parsed.title == "Send the deck to Priya" and parsed.estimate_minutes == 30
    assert parsed.scheduled_date == c.clock.today() + timedelta(days=1)


def test_ai_capture_api_never_saves(client: TestClient) -> None:
    assert client.post("/api/capture/ai", json={"text": "remind me to call Ana"}).status_code == 503
    assert client.get("/api/tasks").json() == []


def _page(c: Container, body: str) -> str:
    from ppos.domain.book import NodeKind

    b = c.book.create_book("Prompts")
    return c.book.create_node(b.id, NodeKind.PAGE, "Refactor", body=body).id


def test_improve_streams_then_stores_a_version(c: Container, server: str) -> None:
    pid = _page(c, "refactor the parser pls")
    with pytest.raises(AIUnavailableError):
        list(c.book.improve_stream(pid, "clearer"))
    c.ai.apply(LLMConfig(enabled=True, base_url=server))
    events = list(c.book.improve_stream(pid, "clearer"))
    deltas = [e["text"] for e in events if e["type"] == "delta"]
    done = events[-1]
    assert len(deltas) > 5, "the answer arrives in pieces"
    assert done["type"] == "done" and done["improved"] == "".join(deltas).strip()
    assert done["improved"].startswith("Goal: Refactor the parser pls")
    assert done["model"] == "fake-llm" and done["template"] == "writing.improve_prompt@v1"
    assert c.book.node(pid).body == "refactor the parser pls"  # original untouched
    assert c.book.versions(pid)[0].version == done["version"]
    with pytest.raises(ValidationError):
        c.book.improve_stream(pid, "nonsense")


def test_explain_changes_drops_ungrounded_notes(c: Container, server: str) -> None:
    c.ai.apply(LLMConfig(enabled=True, base_url=server))
    original = "refactor the parser pls"
    improved = fake_llm.improve(f"<<<\n{original}\n>>>")
    notes, model = c.book.explain(original, improved)
    assert model == "fake-llm" and len(notes) == 3
    assert not any("300 percent" in n for n in notes), "quotes words found in neither text"
    assert notes[0].startswith("Split the request")


def test_improve_stream_api(client: TestClient, server: str) -> None:
    c: Container = client.app.state.container  # type: ignore[attr-defined]
    c.ai.apply(LLMConfig(enabled=True, base_url=server))
    pid = _page(c, "add tests for the cache")
    with client.stream("POST", f"/api/book-nodes/{pid}/improve/stream", json={}) as r:
        assert r.headers["content-type"].startswith("application/x-ndjson")
        import json

        events = [json.loads(line) for line in r.iter_lines() if line]
    assert events[-1]["type"] == "done" and events[-1]["version"] >= 1
    r2 = client.post(
        "/api/book/explain-changes",
        json={"original": "add tests", "improved": events[-1]["improved"]},
    )
    assert r2.status_code == 200 and r2.json()["notes"]
    assert (
        client.post(f"/api/book-nodes/{pid}/improve/stream", json={"style": "x"}).status_code == 422
    )


def test_career_and_skills_suggest_by_meaning(c: Container, server: str) -> None:
    exp = c.career.add_expectation("L5", "Mentors engineers")
    coached = c.facts.add_own(c.documents, "achievement", "Coached Ana in design reviews", "")
    c.facts.add_own(c.documents, "achievement", "Shipped the billing migration early", "")
    c.facts.add_own(c.documents, "achievement", "Cut the build time of the monorepo", "")
    c.facts.add_own(c.documents, "achievement", "Wrote the incident runbook for paging", "")
    assert c.career.suggestions(exp.id) == []  # no shared words, no embedding model
    c.ai.apply(LLMConfig(enabled=True, base_url=server, embedding_model="fake-embed"))
    [s] = c.career.suggestions(exp.id)
    assert s.fact.id == coached.id and s.shared == () and s.similarity
    assert c.career.link(exp.id, coached.id).origin == "suggestion"
    skill = c.skills.create("Mentoring")
    [h] = c.skills.suggestions(skill.id)
    assert h.fact.id == coached.id and h.similarity
    # the model goes away: word matching only, nothing breaks
    c.ai.apply(LLMConfig(enabled=True, base_url="http://127.0.0.1:9/v1", embedding_model="x"))
    assert c.skills.suggestions(skill.id) == []


def test_stopping_a_stream_closes_the_model_connection(c: Container, server: str) -> None:
    pid = _page(c, "refactor the parser pls")
    c.ai.apply(LLMConfig(enabled=True, base_url=server))
    events = c.book.improve_stream(pid, "clearer")
    assert next(events)["type"] == "delta"
    events.close()  # what the server does when the browser stops reading
    assert c.book.versions(pid) == [] or all(v.source.value != "ai" for v in c.book.versions(pid))


def test_assistant_finds_meetings_people_goals_and_reviews(c: Container) -> None:
    from datetime import datetime, timezone

    now = datetime(2026, 11, 24, 9, tzinfo=timezone.utc)
    c.meetings.log_call(
        "Design review", now - timedelta(days=2), 45, people=["Priya Sharma"], note="Agreed on RRF."
    )
    c.meetings.log_call("Planning", now + timedelta(days=3), 30, people=["Priya Sharma"])
    c.meetings.log_call("Lunch", now - timedelta(days=1), 30, people=["Ana"])
    c.goals.create("Lead the retrieval launch", "year", description="Ship hybrid search.")
    c.reviews.open("month", "2026-10")
    r = c.reviews.open("month", "2026-10")
    c.reviews.update(r.id, {"highlights": "- Shipped the benchmark"})

    sources, _ = c.assistant.search("When did I last meet Priya?")
    kinds = [s.kind for s in sources]
    assert "person" in kinds and "meeting" in kinds
    person = next(s for s in sources if s.kind == "person")
    assert "Last met 2026-11-22" in person.text and person.link.startswith("people/")
    assert all("Lunch" not in s.title for s in sources)  # Ana's lunch is not about Priya

    goals, _ = c.assistant.search("What are my goals?")
    assert goals[0].kind == "goal" and "retrieval launch" in goals[0].title
    assert goals[0].link == "goals"

    revs, _ = c.assistant.search("What did I highlight in my October review?")
    assert any(s.kind == "review" and "Shipped the benchmark" in s.text for s in revs)


def test_example_questions_are_answerable_from_structured_records(c: Container) -> None:
    from datetime import datetime, timezone

    from ppos.domain.tasks import TaskStatus

    now = datetime(2026, 11, 24, 9, tzinfo=timezone.utc)  # Tuesday
    blocked = c.tasks.create("Re-ranker experiment on A100 pool", notes="Waiting for GPU quota")
    c.tasks.move(blocked.id, status=TaskStatus.BLOCKED)
    c.skills.create("System design", target_level=4)
    c.meetings.log_call(
        "Sync", now - timedelta(days=8), 30, people=["Ana"], note="Agreed on rollout plan"
    )
    c.meetings.log_call(
        "Old one", now - timedelta(days=40), 30, people=["Ana"], note="Ancient history"
    )
    c.notes.create(title="Retro thoughts", body="We decided to cut scope.")

    sources, _ = c.assistant.search("Which tasks are blocked and why?")
    hit = next(s for s in sources if s.kind == "task")
    assert "Re-ranker" in hit.title and "blocked" in hit.text and "GPU quota" in hit.text

    sources, _ = c.assistant.search("What skills am I weakest at?")
    assert any(
        s.kind == "skill" and "System design" in s.title and "not rated" in s.text for s in sources
    )

    sources, _ = c.assistant.search("What did I decide last week?")  # Mon 16 – Sun 22 Nov
    texts = " ".join(s.text for s in sources)
    assert "rollout plan" in texts and "Ancient history" not in texts


def test_assistant_overdue_means_what_today_means(c: Container) -> None:
    """N-11: scheduled for a past day (or never scheduled and past its deadline) is overdue;
    a task only *due* in the past but planned for the future is not."""
    today = c.clock.today()
    late = c.tasks.create("Planned for Thursday", scheduled_date=today - timedelta(days=3))
    past_due = c.tasks.create("Due last week, never planned", due_date=today - timedelta(days=7))
    future = c.tasks.create(
        "Due last week but planned tomorrow",
        due_date=today - timedelta(days=7),
        scheduled_date=today + timedelta(days=1),
    )
    fine = c.tasks.create("Planned today", scheduled_date=today)
    sources, _ = c.assistant.search("What is overdue?")
    ids = {s.id for s in sources if s.kind == "task"}
    assert {late.id, past_due.id} <= ids
    assert future.id not in ids and fine.id not in ids
    text = next(s.text for s in sources if s.id == late.id)
    assert "Scheduled for" in text


def test_decision_questions_retrieve_the_note_that_records_the_decision(c: Container) -> None:
    """B4-8: "what did I decide about X" must find the sync note with the Decisions section even
    when many tasks, goals and design notes mention X."""
    for i in range(8):
        c.tasks.create(f"Hybrid retrieval benchmark step {i}")
    c.goals.create("Take hybrid retrieval to internal beta", "quarter")
    c.notes.create(
        title="Hybrid retrieval design",
        body="Hybrid retrieval combines BM25 with dense vectors using RRF.",
        kind=NoteKind.GENERAL,
    )
    sync = c.notes.create(
        title="Weekly sync — Retrieval Platform",
        body="## Decisions\n- Ship hybrid retrieval behind a flag\n- Keep BM25 as a fallback",
        kind=NoteKind.GENERAL,
    )
    c.notes.create(title="Groceries", body="Weekly sync snacks: fruit", kind=NoteKind.GENERAL)
    sources, _ = c.assistant.search("What did I decide about hybrid retrieval?")
    assert sync.id in [s.id for s in sources]
    assert "Groceries" not in [s.title for s in sources]  # no term of the question in it


def test_last_met_prefers_past_meetings_and_next_prefers_future_ones(c: Container) -> None:
    from datetime import datetime, timezone

    now = datetime(2026, 11, 24, 9, tzinfo=timezone.utc)
    c.meetings.log_call("Promotion evidence", now - timedelta(days=2), 30, people=["Priya"])
    c.meetings.log_call("ADR scope", now - timedelta(days=9), 30, people=["Priya"])
    for i in range(1, 7):
        c.meetings.log_call(f"1:1 {i}", now + timedelta(days=7 * i), 30, people=["Priya"])
    sources, _ = c.assistant.search("When did I last meet Priya?")
    titles = [s.title for s in sources if s.kind == "meeting"]
    assert titles[:2] == ["Promotion evidence", "ADR scope"]  # most recent past first
    nxt, _ = c.assistant.search("What's my next 1:1 with Priya?")
    first = next(s.title for s in nxt if s.kind == "meeting")
    assert first == "1:1 1"


def test_last_week_on_a_sunday_is_the_week_that_just_ended() -> None:
    from datetime import date

    from ppos.application.assistant import time_window

    sunday = date(2026, 12, 6)
    assert time_window("what did I do last week?", sunday)[:2] == (date(2026, 11, 30), sunday)
    monday = date(2026, 12, 7)
    assert time_window("last week", monday)[:2] == (date(2026, 11, 30), date(2026, 12, 6))


def test_last_met_ranks_by_date_even_when_a_series_has_the_name_in_its_title(
    c: Container,
) -> None:
    """B5-3: weekly "1:1 with Priya" meetings must not crowd out the real last meeting."""
    from datetime import datetime, timezone

    now = datetime(2026, 11, 24, 9, tzinfo=timezone.utc)  # the fixture clock
    for i in range(1, 5):
        c.meetings.log_call("1:1 with Priya", now - timedelta(days=7 * i), 30, people=["Priya"])
    c.meetings.log_call("Promotion evidence", now - timedelta(days=3), 30, people=["Priya"])
    c.meetings.log_call("ADR scope", now - timedelta(days=5), 30, people=["Priya"])
    for q in (
        "When did I last meet Priya?",
        "When did I last see Priya?",
        "last time I talked to Priya",
    ):
        sources, _ = c.assistant.search(q)
        assert sources[0].kind == "person" and "Last met 2026-11-21" in sources[0].text, q
        titles = [s.title for s in sources if s.kind == "meeting"]
        assert titles[:2] == ["Promotion evidence", "ADR scope"], (q, titles)


def test_schedule_questions_without_a_name_retrieve_meetings(c: Container) -> None:
    """B5-7: "tomorrow", a weekday, "who did I meet most recently" list the right meetings."""
    from datetime import date, datetime, timezone

    from ppos.application.assistant import time_window

    now = datetime(2026, 11, 24, 9, tzinfo=timezone.utc)  # Tuesday
    c.meetings.log_call("Standup", now + timedelta(days=1, hours=1), 15, people=["Ana"])
    c.meetings.log_call("Design review", now + timedelta(days=1, hours=5), 45)
    c.meetings.log_call("Roadmap", now + timedelta(days=2), 30)
    c.meetings.log_call("Lunch", now - timedelta(days=2), 30, people=["Ana"])
    titles = [s.title for s in c.assistant.search("What meetings do I have tomorrow?")[0]]
    assert {"Standup", "Design review"} <= set(titles) and "Roadmap" not in titles
    assert "Roadmap" in [s.title for s in c.assistant.search("what is on on Thursday?")[0]]
    recent = [
        s for s in c.assistant.search("Who did I meet most recently?")[0] if s.kind == "meeting"
    ]
    assert recent and recent[0].title == "Lunch"
    mon = date(2026, 12, 7)
    assert time_window("tomorrow", mon)[:2] == (date(2026, 12, 8),) * 2
    assert time_window("what is on friday", mon)[:2] == (date(2026, 12, 11),) * 2
    assert time_window("last friday", mon)[:2] == (date(2026, 12, 4),) * 2
    assert time_window("next week", mon)[:2] == (date(2026, 12, 14), date(2026, 12, 20))


def test_ai_capture_keeps_the_words_you_typed(client: TestClient) -> None:
    """B5-8: the AI line becomes the task; your own words become its description / note."""
    mine = "Tomorrow at 3pm I meet Priya about the promotion packet; bring the benchmark report"
    task = client.post(
        "/api/capture", json={"text": "Prepare promotion packet #promo", "original": mine}
    ).json()
    assert task["kind"] == "task" and task["task"]["description"] == mine
    note = client.post("/api/capture", json={"text": "note: packet ideas", "original": mine}).json()
    assert mine in note["note"]["body"] and note["note"]["body"].startswith("packet ideas")
    meeting = client.post(
        "/api/capture", json={"text": "meeting: Packet review tomorrow 15:00", "original": mine}
    ).json()
    assert meeting["meeting"]["note"] == mine
    # no AI rewrite (same text): nothing is added
    same = client.post("/api/capture", json={"text": "Plain task", "original": "Plain task"}).json()
    assert same["task"]["description"] == ""


def test_ai_capture_warns_when_your_words_name_a_time_the_line_lost() -> None:
    from ppos_api.routes.planning import _NAMES_A_TIME

    assert _NAMES_A_TIME.search("Tomorrow at 3pm I meet Priya")
    assert _NAMES_A_TIME.search("review on Friday")
    assert not _NAMES_A_TIME.search("Write the design notes for chunking")


def test_rewrite_changes_flag_number_words_names_negation_and_dropped_sentences() -> None:
    from ppos.application.assistant import rewrite_changes

    src = "Priya said two teams agreed. We will not ship Friday. Budget is fine."
    assert rewrite_changes(src, src, "clearer") == []
    out = "Dana said three teams agreed. We will ship Friday."
    notes = " | ".join(rewrite_changes(src, out, "clearer"))
    assert "number words" in notes and "names" in notes and "negation" in notes
    assert "dropped" in notes
    shorter = " ".join(rewrite_changes(src, "Priya said two teams agreed.", "shorter"))
    assert "dropped" not in shorter  # a shorter text is expected to lose sentences


def test_today_and_past_weekday_questions_retrieve_that_days_meetings(c: Container) -> None:
    """B6-6: "today" beats the notes touched today; "did I have on Friday" is the last Friday."""
    from datetime import date, datetime, timezone

    from ppos.application.assistant import time_window

    now = datetime(2026, 11, 24, 9, tzinfo=timezone.utc)  # Tuesday
    for i in range(7):  # notes written today would crowd the meetings out
        c.notes.create(title=f"Scratch {i}", body="today thoughts", kind=NoteKind.GENERAL)
    c.meetings.log_call("Standup", now + timedelta(hours=1), 15)
    c.meetings.log_call("Design review", now + timedelta(hours=5), 45)
    c.meetings.log_call("Last Friday sync", now - timedelta(days=4), 30)
    c.meetings.log_call("Next Friday sync", now + timedelta(days=3), 30)
    today = [
        s.title
        for s in c.assistant.search("What meetings did I have today?")[0]
        if s.kind == "meeting"
    ]
    assert {"Standup", "Design review"} <= set(today)
    past = [s.title for s in c.assistant.search("Did I have a meeting on Friday?")[0]]
    assert "Last Friday sync" in past and "Next Friday sync" not in past
    ahead = [s.title for s in c.assistant.search("What meetings do I have on Friday?")[0]]
    assert "Next Friday sync" in ahead and "Last Friday sync" not in ahead
    mon = date(2026, 12, 7)
    assert time_window("what did I have on friday", mon)[:2] == (date(2026, 12, 4),) * 2
    assert time_window("what did I have on monday", mon)[:2] == (mon,) * 2
    assert time_window("what do I have on friday", mon)[:2] == (date(2026, 12, 11),) * 2
    assert time_window("what was scheduled for friday", mon)[:2] == (date(2026, 12, 4),) * 2
    assert time_window("which meetings were planned on friday", mon)[:2] == (date(2026, 12, 4),) * 2
    assert time_window("what is scheduled for friday", mon)[:2] == (date(2026, 12, 11),) * 2


def test_ai_capture_warning_names_what_to_write(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """P6-f: the warning quotes the words and says how to write them, not "this line has none"."""
    container = client.app.state.container  # type: ignore[attr-defined]
    monkeypatch.setattr(
        container.assistant, "capture_line", lambda text: ("Call Ana tomorrow 3pm", "fake")
    )
    out = client.post("/api/capture/ai", json={"text": "call Ana tomorrow at 3pm"}).json()
    assert "tomorrow 3pm" in out["warning"] and "@tomorrow 3pm" in out["warning"]
    assert "has none" not in out["warning"]
    monkeypatch.setattr(container.assistant, "capture_line", lambda text: ("Call Ana", "fake"))
    out = client.post("/api/capture/ai", json={"text": "call Ana tomorrow at 3pm"}).json()
    assert "lost it" in out["warning"]


def test_rewrite_changes_flag_currency_weekday_before_after_and_hedge_changes() -> None:
    from ppos.application.assistant import rewrite_changes

    src = (
        "The plumber quoted €900. Ines thinks the tiles will cost about €640. "
        "We must not order the worktop before Friday."
    )
    assert rewrite_changes(src, src, "grammar") == []
    same = src.replace("thinks", "think").replace("€900", "900 euros")  # inflection and € -> euros
    assert not any(
        k in n for n in rewrite_changes(src, same, "grammar") for k in ("currency", "sure or exact")
    )
    assert any(
        "currency" in n for n in rewrite_changes(src, src.replace("€900", "$900"), "grammar")
    )
    assert any(
        "weekday" in n for n in rewrite_changes(src, src.replace("Friday", "Thursday"), "grammar")
    )
    assert any(
        "before / after" in n
        for n in rewrite_changes(src, src.replace("before", "after"), "grammar")
    )
    notes = rewrite_changes(
        src, src.replace("about", "exactly").replace("thinks", "knows"), "grammar"
    )
    assert any("how sure or exact" in n for n in notes)


def test_a_busy_day_lists_every_meeting_of_that_day(c: Container) -> None:
    """A schedule question is about that day's meetings, all of them (not the first five)."""
    from datetime import datetime, timezone

    now = datetime(2026, 11, 24, 9, tzinfo=timezone.utc)
    for i in range(14):
        c.meetings.log_call(f"Busy day meeting {i:02d}", now + timedelta(minutes=10 * i), 10)
    got = {
        s.title
        for s in c.assistant.search("What meetings did I have today?")[0]
        if s.kind == "meeting"
    }
    assert got == {f"Busy day meeting {i:02d}" for i in range(14)}


def test_a_prompt_too_long_to_improve_is_said_before_the_call(c: Container, server: str) -> None:
    c.ai.apply(LLMConfig(enabled=True, base_url=server))
    pid = _page(c, "word " * 8000)
    with pytest.raises(ValidationError, match="too long to be improved"):
        c.book.improve_stream(pid, "clearer")
    with pytest.raises(ValidationError, match="too long to be improved"):
        c.book.improve(pid, "clearer")
