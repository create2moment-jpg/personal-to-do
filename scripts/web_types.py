"""Write the web app's types from the API's own schema: ``apps/web/src/lib/api.gen.ts``.

    python scripts/web_types.py           write the file
    python scripts/web_types.py --check   only say whether it is up to date (exit code 1 when not)

``tests/api/test_web_types.py`` does the same check. Every named schema of the OpenAPI document
becomes one exported type. The server always sends every field of an answer, so none of them is
optional there; in what the app sends, a field with a default may be left out.
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "apps" / "web" / "src" / "lib" / "api.gen.ts"
HEADER = """\
// Made by scripts/web_types.py from the API's schema. Do not edit: change the models
// in apps/api and run `python scripts/web_types.py` again. The app uses them through lib/types.ts.
"""
PLAIN = {
    "string": "string",
    "integer": "number",
    "number": "number",
    "boolean": "boolean",
    "null": "null",
}


def name_of(schema_name: str) -> str:
    """A model name used in two route files gets the file's name in front (`GoalsNodeOut`)."""
    *folder, name = schema_name.split("__")
    return "".join(ch for ch in "".join(p.title() for p in folder[-1:]) + name if ch.isalnum())


def ts_type(schema: dict[str, Any], indent: str = "") -> str:
    if "$ref" in schema:
        return name_of(schema["$ref"].rsplit("/", 1)[-1])
    if "const" in schema:
        return json.dumps(schema["const"], ensure_ascii=False)
    if "enum" in schema:
        return " | ".join(json.dumps(v, ensure_ascii=False) for v in schema["enum"])
    for key in ("anyOf", "oneOf"):
        if key in schema:
            return " | ".join(dict.fromkeys(ts_type(s, indent) for s in schema[key]))
    if "allOf" in schema:
        return " & ".join(ts_type(s, indent) for s in schema["allOf"])
    kind = schema.get("type")
    if kind == "array":
        if "prefixItems" in schema:
            return f"[{', '.join(ts_type(s, indent) for s in schema['prefixItems'])}]"
        item = ts_type(schema.get("items", {}), indent)
        return f"({item})[]" if " " in item and not item.startswith("{") else f"{item}[]"
    if kind == "object":
        if "properties" in schema:
            return fields(schema, indent)
        extra = schema.get("additionalProperties")
        value = ts_type(extra, indent) if isinstance(extra, dict) else "unknown"
        return f"Record<string, {value}>"
    if kind is None:
        return "unknown"
    return PLAIN[kind]


def fields(schema: dict[str, Any], indent: str = "") -> str:
    required = schema.get("required", ())
    inner = indent + "  "
    lines = ["{"]
    for name, field in schema["properties"].items():
        key = name if name.isidentifier() else json.dumps(name)
        mark = "" if name in required else "?"
        lines.append(f"{inner}{key}{mark}: {ts_type(field, inner)};")
    return "\n".join([*lines, indent + "}"])


def refs(node: Any) -> set[str]:
    """The names of the schemas mentioned anywhere in this part of the document."""
    if isinstance(node, list):
        return set().union(*map(refs, node))
    if not isinstance(node, dict):
        return set()
    own = {str(node["$ref"]).rsplit("/", 1)[-1]} if "$ref" in node else set()
    return own.union(*map(refs, node.values()))


def only_in_answers(openapi: dict[str, Any]) -> set[str]:
    schemas = openapi["components"]["schemas"]

    def reach(start: set[str]) -> set[str]:
        seen: set[str] = set()
        while todo := start - seen:
            seen |= todo
            start = set().union(*(refs(schemas[name]) for name in todo))
        return seen

    calls = [op for path in openapi["paths"].values() for op in path.values()]
    asked = reach(set().union(*(refs(op.get("requestBody")) for op in calls)))
    return reach(set().union(*(refs(op.get("responses")) for op in calls))) - asked


def render(openapi: dict[str, Any]) -> str:
    out = [HEADER]
    schemas = openapi["components"]["schemas"]
    if len({name_of(raw) for raw in schemas}) != len(schemas):
        raise SystemExit("two models would get the same type name: rename one")
    answers = only_in_answers(openapi)
    for raw, schema in sorted(schemas.items(), key=lambda item: name_of(item[0])):
        name = name_of(raw)
        if schema.get("type") == "object" and "properties" in schema:
            if raw in answers:
                always = [
                    k for k, v in schema["properties"].items() if not v.get("x-may-be-missing")
                ]
                schema = {**schema, "required": always}
            out.append(f"export interface {name} {fields(schema)}\n")
        else:
            out.append(f"export type {name} = {ts_type(schema)};\n")
    return "\n".join(out)


def current() -> str:
    """The file's text for the API as it is now (the app is built on an empty, temporary folder)."""
    from ppos.infrastructure.config import Settings
    from ppos_api.main import create_app

    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        settings = Settings(local_data_dir=Path(tmp) / "data", web_dist_dir=Path(tmp) / "no-web")
        return render(create_app(settings).openapi())


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="only check that it is up to date")
    text = current()
    if parser.parse_args().check:
        if TARGET.is_file() and TARGET.read_text(encoding="utf-8") == text:
            print("the web app's types match the API")
            return 0
        print("the web app's types are out of date: run python scripts/web_types.py")
        return 1
    TARGET.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {TARGET.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
