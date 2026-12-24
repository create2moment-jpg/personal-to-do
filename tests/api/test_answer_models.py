"""B-095: the declared answer models say exactly what the calls answer.

The models are not run by the app (``ppos_api/answers``), so this is where they are held against
real answers over the demo data: strictly, with no key added, dropped or turned into another kind.
"""

from __future__ import annotations

import typing
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from pydantic import BaseModel, TypeAdapter

from ppos.bootstrap import build_container
from ppos.demo import seed_demo
from ppos.infrastructure.config import Settings
from ppos.shared.clock import FixedClock
from ppos_api.answers import Answer
from ppos_api.answers.boards import BoardShownOut, BoardVersionShownOut
from ppos_api.answers.scratch_export import ArchivedPadOut
from ppos_api.main import create_app
from ppos_api.routes.boards import BoardOut, BoardVersionOut
from ppos_api.routes.scratch import PadSummary
from tests.answer_calls import AREAS


def _routes(routes: list[Any]) -> Iterator[APIRoute]:
    for r in routes:
        if isinstance(r, APIRoute):
            yield r
        else:
            inner = getattr(r, "routes", None) or getattr(
                getattr(r, "original_router", None), "routes", []
            )
            yield from _routes(inner)


def _models(annotation: Any, seen: set[type]) -> set[type]:
    if isinstance(annotation, type) and issubclass(annotation, Answer) and annotation not in seen:
        seen.add(annotation)
        for f in annotation.model_fields.values():
            _models(f.annotation, seen)
    for part in typing.get_args(annotation):
        _models(part, seen)
    return seen


def _used(value: Any, seen: set[type]) -> None:
    if isinstance(value, BaseModel):
        seen.add(type(value))
        value = list(dict(value).values())
    if isinstance(value, dict):
        value = list(value.values())
    if isinstance(value, list):
        for part in value:
            _used(part, seen)


def declared_routes(app: Any) -> dict[tuple[str, str], Any]:
    found = {}
    for route in _routes(app.routes):
        for answer in route.responses.values():
            model = answer.get("model")
            if model is not None and _models(model, set()):
                found[(next(iter(route.methods)), route.path)] = model
    return found


@pytest.fixture
def demo(settings: Settings, clock: FixedClock) -> Iterator[TestClient]:
    seed_demo(build_container(settings, clock))
    app = create_app(settings, clock)
    headers = {"Authorization": f"Bearer {app.state.api_token}"}
    with TestClient(app, base_url="http://127.0.0.1", headers=headers) as c:
        yield c


def test_every_declared_call_is_tried(settings: Settings) -> None:
    declared = set(declared_routes(create_app(settings)))
    tried = {key for calls in AREAS.values() for key in calls.covers}
    assert declared == tried


@pytest.mark.parametrize("area", sorted(AREAS))
def test_the_answers_are_what_the_models_say(demo: TestClient, area: str) -> None:
    models = declared_routes(demo.app)
    reached: set[type] = set()
    used: set[type] = set()
    tried: set[tuple[str, str]] = set()
    for key, answer in AREAS[area].run(demo):
        assert answer.status_code < 300, (key, answer.text)
        adapter = TypeAdapter(models[key])
        said = adapter.validate_json(answer.content, strict=True)
        assert adapter.dump_python(said, mode="json", exclude_unset=True) == answer.json(), key
        _models(models[key], reached)
        _used(said, used)
        tried.add(key)
    assert tried == set(AREAS[area].covers)
    # a list that stayed empty would have proved nothing about what is in it
    assert not reached - used, sorted(m.__name__ for m in reached - used)


@pytest.mark.parametrize(
    ("copy", "of"),
    [
        (BoardShownOut, BoardOut),
        (BoardVersionShownOut, BoardVersionOut),
        (ArchivedPadOut, PadSummary),
    ],
)
def test_a_model_copied_from_a_route_keeps_its_fields(
    copy: type[BaseModel], of: type[BaseModel]
) -> None:
    """A field added to the route's model must be added here, or the web type lacks it."""
    assert set(copy.model_fields) == set(of.model_fields)
