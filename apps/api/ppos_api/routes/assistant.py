"""Assistant API: hybrid search, grounded answers, day-plan proposals."""

from __future__ import annotations

from dataclasses import asdict
from datetime import date

from fastapi import APIRouter, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from ppos_api.deps import ContainerDep
from ppos_api.streaming import ndjson

router = APIRouter(prefix="/api/assistant", tags=["assistant"])


class AskIn(BaseModel):
    question: str = Field(min_length=3, max_length=2000)


class PlanIn(BaseModel):
    day: date | None = None


class ApplyIn(BaseModel):
    day: date
    top: list[str] = Field(max_length=3)


@router.get("/status")
def status(c: ContainerDep) -> dict[str, object]:
    s = c.assistant.status()
    return asdict(s) | {"ai": c.ai.name != "none"}


@router.post("/index")
def index(c: ContainerDep) -> dict[str, object]:
    return asdict(c.assistant.start_index())


@router.get("/search")
def search(c: ContainerDep, q: str = Query(min_length=2, max_length=500)) -> dict[str, object]:
    sources, semantic = c.assistant.search(q, 12)
    return {"sources": [asdict(s) for s in sources], "semantic": semantic}


@router.post("/ask")
def ask(body: AskIn, c: ContainerDep) -> dict[str, object]:
    return asdict(c.assistant.ask(body.question))


@router.post("/plan-day")
def plan_day(body: PlanIn, c: ContainerDep) -> dict[str, object]:
    p = c.assistant.plan_day(body.day)
    return {
        "day": p.day.isoformat(),
        "top": [
            {"id": t, "title": p.candidates[t], "why": p.plan.reasons.get(t, "")}
            for t in p.plan.top
        ],
        "note": p.plan.note,
        "dropped": p.dropped,
        "model": p.model,
        "capacity_minutes": p.capacity_minutes,
        "meeting_minutes": p.meeting_minutes,
        "current_top": [{"id": t, "title": p.candidates.get(t, "")} for t in p.current_top],
    }


@router.post("/plan-day/apply")
def apply_plan(body: ApplyIn, c: ContainerDep) -> dict[str, object]:
    return {"top": c.assistant.apply_plan(body.day, body.top)}


class RewriteIn(BaseModel):
    text: str = Field(min_length=1, max_length=12_000)
    style: str = Field(max_length=20)
    note_id: str | None = Field(default=None, max_length=64)  # the note the text is from


@router.get("/rewrite-styles")
def rewrite_styles() -> dict[str, str]:
    from ppos.application.assistant import REWRITE_STYLES

    return REWRITE_STYLES


@router.post("/rewrite")
def rewrite(body: RewriteIn, c: ContainerDep) -> dict[str, object]:
    """Writing assistant for notes: returns a proposal; nothing is saved."""
    return asdict(c.assistant.rewrite(body.text, body.style, body.note_id))


class PromptPageOut(BaseModel):
    id: str
    title: str
    book: str
    rated: bool


class NotePromptsOut(BaseModel):
    pages: list[PromptPageOut] = Field(description="Rated ones first, then the last used")
    why: str = Field(description="Why no prompt can be run now; empty when one can")


class NotePromptIn(BaseModel):
    note_id: str = Field(max_length=64)
    prompt_id: str = Field(max_length=64)
    values: dict[str, str] = Field(default_factory=dict, max_length=20)
    text: str = Field(max_length=200_000, description="The selection or the note, as Markdown")


@router.get("/note-prompt", response_model=NotePromptsOut)
def note_prompts(c: ContainerDep) -> NotePromptsOut:
    pages = [PromptPageOut(id=i, title=t, book=b, rated=r) for i, t, b, r in c.prompt_run.pages()]
    return NotePromptsOut(pages=pages, why=c.prompt_run.why_not())


@router.post("/note-prompt/stream")
def note_prompt_stream(body: NotePromptIn, request: Request, c: ContainerDep) -> StreamingResponse:
    """Newline-delimited JSON: ``start``, ``delta`` while the model writes, then ``done``."""
    events = c.prompt_run.run(body.note_id, body.prompt_id, body.values, body.text)
    return ndjson(request, events)
