"""`ppos import`: check files in the ppos-import format (a dry run), then `--apply` them."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from ppos.domain.import_format import SECTIONS, Problem
from ppos.infrastructure.config import REPO_ROOT, Settings, enforce_data_boundary
from ppos.shared.errors import PposError

SCHEMA_FILE = REPO_ROOT / "schemas" / "import.v1.json"
EXAMPLE_FILE = REPO_ROOT / "schemas" / "import.v1.example.json"
SHOW = 12  # names listed per group before "... and N more"


def _more(items: list[str], indent: str = "    ") -> list[str]:
    lines = [f"{indent}{t}" for t in items[:SHOW]]
    if len(items) > SHOW:
        lines.append(f"{indent}... and {len(items) - SHOW} more")
    return lines


def _read_text(path: Path, what: str) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except OSError as exc:
        raise PposError(f"cannot read the {what} ({path}): {exc}") from exc


def _load_files(files: list[str]) -> tuple[list[tuple[str, Any]], list[Problem]]:
    docs: list[tuple[str, Any]] = []
    problems: list[Problem] = []
    for name in files:
        try:
            docs.append((name, json.loads(Path(name).read_text(encoding="utf-8-sig"))))
        except OSError as exc:
            problems.append(Problem(name, f"cannot be read ({exc.strerror or exc})"))
        except ValueError as exc:
            problems.append(
                Problem(
                    name,
                    f"is not valid JSON ({exc}). Ask the model for the JSON only, "
                    "without text or ``` fences around it",
                )
            )
    return docs, problems


def render_plan(plan: Any, ledger_path: Path, apply: bool, notes: list[str]) -> list[str]:
    out = [
        f"ppos import - {'APPLY' if apply else 'dry run (nothing is written)'}: "
        f"{plan.files} file(s), source: {', '.join(plan.sources) or '?'}"
    ]
    out += [f"note: {n}" for n in notes]
    titles = {
        "projects": "Projects",
        "people": "People",
        "tasks": "Tasks",
        "notes": "Notes",
        "meetings": "Meetings",
    }
    for section in SECTIONS:
        items = plan.entries[section]
        if not items:
            continue
        create = plan.with_action(section, "create")
        match = plan.with_action(section, "match")
        skip = plan.with_action(section, "skip")
        parts = [f"{len(create)} to create"]
        if match:
            parts.append(f"{len(match)} matched to existing")
        if skip:
            parts.append(f"{len(skip)} skipped (already imported)")
        out.append(f"{titles[section]}: {len(items)} in the files - " + ", ".join(parts))
        if section in ("projects", "people"):
            out += _more([f'CREATE  "{e.label}"' for e in create])
            out += _more([f'MATCHED "{e.label}" -> the one you already have' for e in match])
        out += _more([f'SKIPPED "{e.label}" (ref {e.key[2]})' for e in skip])
        if section == "tasks":
            sub = len(plan.subtasks)
            deps = len(plan.dependencies)
            out.append(f"    subtasks to create: {sub}; dependencies to create: {deps}")
    if plan.people_from_meetings:
        out.append(f"People created from attendees and tasks: {len(plan.people_from_meetings)}")
        out += _more([f'CREATE  "{n}"' for n in plan.people_from_meetings])
    if plan.warnings:
        out.append(f"Warnings ({len(plan.warnings)}):")
        out += [f"  - {w}" for w in plan.warnings]
    if plan.errors:
        out.append(f"Problems to fix ({len(plan.errors)}):")
        out += [f"  - {p}" for p in plan.errors]
    if plan.ok:
        if plan.nothing_to_do:
            out.append("Nothing new to import: everything in these files is already there.")
        elif not apply:
            out.append("No problems found. Add --apply to import (a backup is taken first).")
    else:
        out.append("Nothing was imported. Fix the problems above and run the check again.")
    out.append(f"(ledger of what was imported: {ledger_path})")
    return out


def cmd_import(args: argparse.Namespace) -> int:
    from ppos.application.importer import ImportPlanner
    from ppos.cli import _settings, announce_data_dir
    from ppos.infrastructure import migrations as mig
    from ppos.infrastructure.db import connect
    from ppos.infrastructure.import_ledger import ImportLedger, ledger_path

    if args.schema:
        print(f"schema file: {SCHEMA_FILE}", file=sys.stderr)
        print(_read_text(SCHEMA_FILE, "schema"), end="")
        return 0
    if args.example:
        print(_read_text(EXAMPLE_FILE, "example file"), end="")
        return 0
    if not args.files:
        print(
            "error: name the file(s) to import, e.g. `ppos import import-01.json` "
            "(`ppos import --example` shows the format)",
            file=sys.stderr,
        )
        return 2
    settings: Settings = _settings(args)
    enforce_data_boundary(settings)
    announce_data_dir(settings)
    schema = json.loads(_read_text(SCHEMA_FILE, "schema"))
    docs, problems = _load_files(args.files)

    notes: list[str] = []
    state = "missing"
    if settings.db_path.exists():
        conn = connect(settings.db_path)
        try:
            state = "pending" if mig.pending(conn, mig.discover(settings.migrations_dir)) else "ok"
        finally:
            conn.close()
    if state != "ok":
        notes.append(
            "the database "
            + ("does not exist yet" if state == "missing" else "has pending migrations")
            + ": projects and people you already have were not looked at. Run `ppos migrate up`."
        )
    ledger = ImportLedger(ledger_path(settings))
    from ppos.infrastructure.sqlite_repos import SqliteUnitOfWorkFactory

    planner = ImportPlanner(SqliteUnitOfWorkFactory(settings.db_path), ledger, schema)
    plan = planner.plan(docs, database=state == "ok")
    plan.errors[:0] = problems
    plan.files += len(problems)
    for line in render_plan(plan, ledger_path(settings), args.apply, notes):
        print(line)
    if not plan.ok:
        return 1
    if not args.apply:
        return 0
    if state != "ok":
        print(
            "error: the database has not been set up or needs upgrading: run `ppos migrate up` "
            "first, then import again",
            file=sys.stderr,
        )
        return 1
    if plan.nothing_to_do:
        return 0
    return _apply(settings, plan, ledger)


def _apply(settings: Settings, plan: Any, ledger: Any) -> int:
    from ppos.application.importer import ImportService
    from ppos.bootstrap import build_container
    from ppos.infrastructure.backup import create_backup

    info = create_backup(settings, label="pre-import")
    print(f"backup written: {info.path}")
    c = build_container(settings)
    service = ImportService(
        c.tasks, c.projects, c.people, c.notes, c.meetings, c.settings_service.tz, ledger
    )
    result = service.apply(plan)
    for section, n in result.created.items():
        print(f"created {n} {section}")
    print(f"created {result.subtasks} subtasks and {result.dependencies} dependencies")
    if result.failed:
        print(
            f"error: stopped part-way: {result.failed}\n"
            "  What was created so far is recorded; fix the problem and run the same command "
            "again to carry on without duplicating anything.",
            file=sys.stderr,
        )
        return 1
    print("done. Open the app and check Tasks, Projects, People, Notes and Meetings.")
    return 0
