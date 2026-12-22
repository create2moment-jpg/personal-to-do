"""The web app's types are made from the API's schema and are up to date (B-083)."""

from __future__ import annotations

import importlib.util
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "web_types", Path(__file__).parents[2] / "scripts" / "web_types.py"
)
assert _spec and _spec.loader
web_types = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(web_types)


def test_the_generated_types_are_up_to_date() -> None:
    written = web_types.TARGET.read_text(encoding="utf-8")
    assert written == web_types.current(), "run: python scripts/web_types.py"


def _answer(name: str) -> dict[str, object]:
    return {"content": {"application/json": {"schema": {"$ref": f"#/components/schemas/{name}"}}}}


def test_what_the_types_look_like() -> None:
    child = {"type": "object", "properties": {"n": {"type": "integer"}}, "required": ["n"]}
    thing = {
        "type": "object",
        "required": ["kind"],
        "properties": {
            "kind": {"enum": ["a", "b"], "type": "string"},
            "many": {"type": "array", "items": {"anyOf": [{"type": "string"}, {"type": "null"}]}},
            "pair": {
                "type": "array",
                "prefixItems": [{"type": "string"}, {"type": "number"}],
                "default": [],
            },
            "child": {"$ref": "#/components/schemas/routes__goals__Child"},
            "extra": {"type": "object", "additionalProperties": {"type": "boolean"}},
            "any-thing": {},
        },
    }
    schemas = {"ThingOut": thing, "ThingIn": thing, "routes__goals__Child": child}
    call = {"requestBody": _answer("ThingIn"), "responses": {"200": _answer("ThingOut")}}
    text = web_types.render({"components": {"schemas": schemas}, "paths": {"/x": {"post": call}}})
    asked, answered = text.split("export interface ThingIn ")[1].split("export interface ThingOut ")
    assert "export interface GoalsChild {\n  n: number;\n}" in text
    assert '  kind: "a" | "b";\n' in asked and "  many?: (string | null)[];\n" in asked
    assert "  many: (string | null)[];\n" in answered  # the server always sends every field
    assert "  pair: [string, number];\n  child: GoalsChild;\n" in answered
    assert '  extra: Record<string, boolean>;\n  "any-thing": unknown;\n' in answered
