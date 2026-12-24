"""What the calls that answer with a plain dictionary say (B-095).

The models are for the schema, so that the web app's types are generated from them. They are not
run on the answers: a route declares one with ``responses=declared(Model)`` and returns what it
always did, byte for byte and at no cost. ``tests/api/test_answer_models.py`` holds every declared
model against real answers, strictly: a key too many, too few or of another kind fails there.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class Answer(BaseModel):
    model_config = ConfigDict(extra="forbid")


def may_be_missing() -> Any:
    """A key that some answers leave out. Every other key is in every answer."""
    return Field(default=None, json_schema_extra={"x-may-be-missing": True})


def declared(model: Any, status: int = 200) -> dict[int | str, dict[str, Any]]:
    return {status: {"model": model}}
