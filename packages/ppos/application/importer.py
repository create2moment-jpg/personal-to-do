"""Import from other tools: check ppos-import files (a dry run), then create what they hold.

Everything is created through the same services the app uses (so audit records, invariants and
search indexing are the usual ones). Nothing that exists is changed or deleted. A ledger of
``source + section + ref -> id`` makes a second run skip what is already imported.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, tzinfo
from typing import Any, Literal, Protocol

from ppos.application.meetings import MeetingService
from ppos.application.notes import NoteService
from ppos.application.people import PeopleService
from ppos.application.ports import UnitOfWorkFactory
from ppos.application.tasks import ProjectService, TaskService
from ppos.domain.import_format import (
    SECTIONS,
    Problem,
    day_at_noon,
    find_cycle,
    parse_day,
    parse_moment,
    repeat_rule,
    validate,
)
from ppos.domain.meetings import MeetingKind
from ppos.domain.notes import MAX_NOTE_BYTES, NoteKind
from ppos.domain.tasks import Priority, TaskKind, TaskStatus
from ppos.shared.errors import PposError

Key = tuple[str, str, str]  # (source, section, ref)
Action = Literal["create", "match", "skip"]


class Ledger(Protocol):
    def get(self, source: str, section: str, ref: str) -> str | None: ...
    def put(self, source: str, section: str, ref: str, item_id: str) -> None: ...
    def save(self) -> None: ...


@dataclass
class Entry:
    key: Key
    file: str
    index: int
    data: dict[str, Any]
    action: Action = "create"
    target_id: str | None = None  # the existing item (match) or the earlier import (skip)
    project_key: Key | None = None
    project_id: str | None = None
    depends: list[Key] = field(default_factory=list)  # tasks of this import
    attendees: list[str] = field(default_factory=list)  # resolved person names

    @property
    def where(self) -> str:
        return f"{self.file}: {self.key[1]}[{self.index}]"

    @property
    def label(self) -> str:
        return str(self.data.get("name") or self.data.get("title") or self.key[2])


@dataclass
class Dependency:
    task: Entry
    on_ref: str
    on_key: Key | None = None  # a task of this import ...
    on_id: str | None = None  # ... or one imported earlier


@dataclass
class Plan:
    errors: list[Problem] = field(default_factory=list)
    warnings: list[Problem] = field(default_factory=list)
    entries: dict[str, list[Entry]] = field(default_factory=lambda: {s: [] for s in SECTIONS})
    sources: list[str] = field(default_factory=list)
    files: int = 0
    subtasks: list[tuple[Entry, int]] = field(default_factory=list)  # (task, subtask index)
    dependencies: list[Dependency] = field(default_factory=list)
    people_from_meetings: list[str] = field(default_factory=list)

    def with_action(self, section: str, action: Action) -> list[Entry]:
        return [e for e in self.entries[section] if e.action == action]

    @property
    def ok(self) -> bool:
        return not self.errors

    @property
    def nothing_to_do(self) -> bool:
        created = sum(len(self.with_action(s, "create")) for s in SECTIONS)
        return created == 0 and not self.subtasks and not self.dependencies


def _name_key(name: str) -> str:
    """The app's own rule for "the same name": SQLite lower() folds ASCII letters only."""
    clean = " ".join(name.split())
    return "".join(c.lower() if c.isascii() else c for c in clean)


def _str(data: dict[str, Any], key: str) -> str | None:
    value = data.get(key)
    return value if isinstance(value, str) else None


class ImportPlanner:
    """Reads the existing data (read only) and the ledger and decides what each item becomes."""

    def __init__(
        self, uow_factory: UnitOfWorkFactory, ledger: Ledger, schema: dict[str, Any] | None = None
    ) -> None:
        self._uow_factory = uow_factory
        self._ledger = ledger
        self._schema = schema

    def plan(self, docs: list[tuple[str, Any]], *, database: bool = True) -> Plan:
        """``docs`` are (file name, parsed JSON). With ``database=False`` nothing existing is
        consulted (no database yet, or it still needs ``ppos migrate up``)."""
        plan = Plan(files=len(docs))
        for name, doc in docs:
            if self._schema is not None:
                for p in validate(self._schema, doc):
                    plan.errors.append(Problem(f"{name}: {p.path}" if p.path else name, p.message))
        if database:
            with self._uow_factory.read() as uow:
                self._analyse(plan, docs, uow)
        else:
            self._analyse(plan, docs, None)
        return plan

    # ------------------------------------------------------------------ analysis
    def _analyse(self, plan: Plan, docs: list[tuple[str, Any]], uow: Any) -> None:
        self._collect(plan, docs)
        existing_people = {_name_key(p.name): p.id for p in uow.people.find()} if uow else {}
        self._projects(plan, uow)
        self._people(plan, existing_people)
        self._tasks(plan, uow)
        self._notes(plan, uow)
        self._meetings(plan, uow, existing_people)
        self._dependency_cycles(plan)

    def _err(self, plan: Plan, where: str, message: str) -> None:
        plan.errors.append(Problem(where, message))

    def _collect(self, plan: Plan, docs: list[tuple[str, Any]]) -> None:
        for file, doc in docs:
            if not isinstance(doc, dict):
                continue
            source = _str(doc, "source")
            if source is None or not source.strip():
                continue
            source = source.strip().lower()
            if source not in plan.sources:
                plan.sources.append(source)
            for section in SECTIONS:
                items = doc.get(section)
                if not isinstance(items, list):
                    continue
                for i, data in enumerate(items):
                    ref = _str(data, "ref") if isinstance(data, dict) else None
                    if ref is None or not ref.strip():
                        continue  # the schema check has already said so
                    key = (source, section, ref)
                    entry = Entry(key, file, i, data)
                    clash = next((e for e in plan.entries[section] if e.key == key), None)
                    if clash is None:
                        plan.entries[section].append(entry)
                    elif clash.data == data:
                        plan.warnings.append(
                            Problem(
                                entry.where,
                                f'ref "{ref}" repeats {clash.where} exactly: imported once',
                            )
                        )
                    else:
                        self._err(
                            plan,
                            f"{entry.where}.ref",
                            f'duplicate ref "{ref}" (also used at {clash.where}, with different '
                            "content)",
                        )

    def _find(self, plan: Plan, source: str, section: str, ref: str) -> Entry | None:
        return next((e for e in plan.entries[section] if e.key == (source, section, ref)), None)

    # -- projects and people
    def _projects(self, plan: Plan, uow: Any) -> None:
        seen: dict[str, Entry] = {}
        for e in plan.entries["projects"]:
            name = _str(e.data, "name") or ""
            key = _name_key(name)
            if key and key in seen:
                self._err(
                    plan, f"{e.where}.name", f'"{name}" is also the name of {seen[key].where}'
                )
                continue
            seen[key] = e
            known = self._ledger.get(*e.key)
            if known is not None:
                e.action, e.target_id = "skip", known
                continue
            found = uow.projects.find_by_name(name) if uow and key else None
            if found is not None:
                e.action, e.target_id = "match", found.id
                if e.data.get("notes") or e.data.get("area") or e.data.get("emoji"):
                    plan.warnings.append(
                        Problem(
                            e.where,
                            f'matches your project "{found.name}": its notes, area '
                            "and emoji are not copied (existing items are never changed)",
                        )
                    )

    def _people(self, plan: Plan, existing: dict[str, str]) -> None:
        seen: dict[str, Entry] = {}
        for e in plan.entries["people"]:
            name = _str(e.data, "name") or ""
            key = _name_key(name)
            if key and key in seen:
                self._err(
                    plan, f"{e.where}.name", f'"{name}" is also the name of {seen[key].where}'
                )
                continue
            seen[key] = e
            known = self._ledger.get(*e.key)
            if known is not None:
                e.action, e.target_id = "skip", known
            elif key in existing:
                e.action, e.target_id = "match", existing[key]
                if e.data.get("role") or e.data.get("talking_points"):
                    plan.warnings.append(
                        Problem(
                            e.where,
                            f'matches "{name}" in People: role and talking points are '
                            "not copied (existing items are never changed)",
                        )
                    )

    # -- tasks
    def _project_ref(self, plan: Plan, uow: Any, e: Entry, field_name: str, spec: str) -> None:
        """Point ``e`` at the project ``spec`` names: a ref of this import or an earlier one, or
        the exact name of a project in this import or in the app."""
        where = f"{e.where}.{field_name}"
        source = e.key[0]
        batch = self._find(plan, source, "projects", spec)
        if batch is not None:
            e.project_key = batch.key
            return
        earlier = self._ledger.get(source, "projects", spec)
        if earlier is not None:
            if uow is not None and uow.projects.get(earlier) is None:
                self._err(
                    plan, where, f'project "{spec}" was imported earlier but no longer exists'
                )
            else:
                e.project_id = earlier
            return
        want = _name_key(spec)
        by_name = next(
            (p for p in plan.entries["projects"] if _name_key(_str(p.data, "name") or "") == want),
            None,
        )
        if by_name is not None:
            e.project_key = by_name.key
            return
        found = uow.projects.find_by_name(spec) if uow is not None else None
        if found is not None:
            e.project_id = found.id
            return
        self._err(plan, where, f'no project with ref or name "{spec}"')

    def _tasks(self, plan: Plan, uow: Any) -> None:
        tasks = plan.entries["tasks"]
        no_completion_day = 0
        for e in tasks:
            d = e.data
            known = self._ledger.get(*e.key)
            if known is not None:
                e.action, e.target_id = "skip", known
            status = d.get("status", "backlog")
            for name in ("scheduled_date", "due_date", "completed_on"):
                v = _str(d, name)
                if v is not None and parse_day(v) is None and len(v) == 10 and v[4] == "-":
                    self._err(plan, f"{e.where}.{name}", f'"{v}" is not a real calendar date')
            if status == "planned" and not d.get("scheduled_date"):
                self._err(
                    plan,
                    f"{e.where}.status",
                    'planned without scheduled_date (use "backlog", and due_date for a deadline)',
                )
            if d.get("status") == "backlog" and d.get("scheduled_date"):
                plan.warnings.append(
                    Problem(e.where, "backlog with a scheduled_date becomes planned on that day")
                )
            if d.get("start_time") and not d.get("scheduled_date"):
                self._err(plan, f"{e.where}.start_time", "start_time needs a scheduled_date")
            if d.get("start_time") and status == "done":
                plan.warnings.append(
                    Problem(e.where, "a finished task has no start time: start_time is not kept")
                )
            if d.get("completed_on") and status != "done":
                self._err(plan, f"{e.where}.completed_on", 'only a task with status "done" has one')
            if status == "done" and not d.get("completed_on"):
                no_completion_day += 1
            repeat = _str(d, "repeat")
            if repeat is not None:
                if repeat_rule(repeat) is None:
                    self._err(
                        plan,
                        f"{e.where}.repeat",
                        f'"{repeat}" is not a repeat Personal OS reads (try "every mon", '
                        '"every weekday", "every 2 weeks", "every month")',
                    )
                elif status == "done":
                    plan.warnings.append(
                        Problem(e.where, "a finished task does not repeat: repeat is not kept")
                    )
                elif not d.get("scheduled_date"):
                    plan.warnings.append(
                        Problem(
                            e.where,
                            "repeat without scheduled_date stays in the backlog until you plan it",
                        )
                    )
            spec = _str(d, "project")
            if spec is not None:
                self._project_ref(plan, uow, e, "project", spec)
            self._task_links(plan, uow, e)
            who = _str(d, "with")
            if who is not None:
                person = self._find(plan, e.key[0], "people", who)
                shown = (_str(person.data, "name") if person else None) or who
                e.attendees.append(" ".join(shown.split()))
        if no_completion_day:
            plan.warnings.append(
                Problem(
                    "tasks",
                    f"{no_completion_day} finished task(s) have no completed_on: "
                    "they will count as finished today",
                )
            )

    def _task_exists(self, uow: Any, task_id: str) -> bool:
        if uow is None:
            return True
        task = uow.tasks.get(task_id)
        return task is not None and task.deleted_at is None

    def _task_links(self, plan: Plan, uow: Any, e: Entry) -> None:
        source, _, ref = e.key
        subtasks = e.data.get("subtasks")
        parent_alive = e.action != "skip" or (e.target_id and self._task_exists(uow, e.target_id))
        if isinstance(subtasks, list):
            for i, sub in enumerate(subtasks):
                if not isinstance(sub, dict) or not parent_alive:
                    continue
                if self._ledger.get(source, "subtasks", f"{ref}#{i}") is None:
                    plan.subtasks.append((e, i))
        deps = e.data.get("depends_on")
        if not isinstance(deps, list):
            return
        for i, dep in enumerate(deps):
            where = f"{e.where}.depends_on[{i}]"
            if not isinstance(dep, str):
                continue
            if dep == ref:
                self._err(plan, where, "a task cannot depend on itself")
                continue
            target = self._find(plan, source, "tasks", dep)
            earlier = self._ledger.get(source, "tasks", dep)
            if target is None and earlier is None:
                self._err(plan, where, f'unknown depends_on ref "{dep}" (no task with that ref)')
                continue
            if target is None and earlier is not None and not self._task_exists(uow, earlier):
                self._err(plan, where, f'task "{dep}" was imported earlier but no longer exists')
                continue
            if target is not None:
                e.depends.append(target.key)
            if self._ledger.get(source, "dependencies", f"{ref}>{dep}") is None and parent_alive:
                plan.dependencies.append(
                    Dependency(e, dep, target.key if target is not None else None, earlier)
                )

    def _dependency_cycles(self, plan: Plan) -> None:
        edges: dict[str, list[str]] = {}
        for e in plan.entries["tasks"]:
            edges[f"{e.key[0]}\0{e.key[2]}"] = [f"{k[0]}\0{k[2]}" for k in e.depends]
        cycle = find_cycle(edges)
        if cycle:
            names = " -> ".join(c.split("\0")[1] for c in cycle)
            self._err(plan, "tasks.depends_on", f"dependency cycle: {names}")

    # -- notes and meetings
    def _notes(self, plan: Plan, uow: Any) -> None:
        for e in plan.entries["notes"]:
            known = self._ledger.get(*e.key)
            if known is not None:
                e.action, e.target_id = "skip", known
            day = _str(e.data, "note_date")
            if day is not None and len(day) == 10 and parse_day(day) is None:
                self._err(plan, f"{e.where}.note_date", f'"{day}" is not a real calendar date')
            body = _str(e.data, "body")
            if body is not None and len(body.encode()) > MAX_NOTE_BYTES:
                self._err(plan, f"{e.where}.body", "is too large for one note")
            spec = _str(e.data, "project")
            if spec is not None:
                self._project_ref(plan, uow, e, "project", spec)

    def _meetings(self, plan: Plan, uow: Any, existing: dict[str, str]) -> None:
        batch_names = {_name_key(_str(p.data, "name") or "") for p in plan.entries["people"]}
        fresh: dict[str, str] = {}
        for e in plan.entries["meetings"]:
            known = self._ledger.get(*e.key)
            if known is not None:
                e.action, e.target_id = "skip", known
            start = _str(e.data, "start")
            if start is not None and len(start) >= 19 and parse_moment(start) is None:
                self._err(plan, f"{e.where}.start", f'"{start}" is not a real date and time')
            spec = _str(e.data, "project")
            if spec is not None:
                self._project_ref(plan, uow, e, "project", spec)
            attendees = e.data.get("attendees")
            for name in attendees if isinstance(attendees, list) else []:
                if not isinstance(name, str):
                    continue
                person = self._find(plan, e.key[0], "people", name)
                shown = (_str(person.data, "name") if person else None) or name
                resolved = " ".join(shown.split())
                e.attendees.append(resolved)
                key = _name_key(resolved)
                if e.action == "create" and key not in existing and key not in batch_names:
                    fresh.setdefault(key, resolved)
        for e in plan.entries["tasks"]:  # "with": somebody who is not in People yet
            for name in e.attendees:
                key = _name_key(name)
                if e.action == "create" and key not in existing and key not in batch_names:
                    fresh.setdefault(key, name)
        plan.people_from_meetings = sorted(fresh.values(), key=str.lower)


@dataclass
class ImportResult:
    created: dict[str, int] = field(default_factory=dict)
    subtasks: int = 0
    dependencies: int = 0
    failed: str | None = None

    def add(self, section: str) -> None:
        self.created[section] = self.created.get(section, 0) + 1


class ImportService:
    """Creates what a checked plan says, in a sensible order, through the application services."""

    def __init__(
        self,
        tasks: TaskService,
        projects: ProjectService,
        people: PeopleService,
        notes: NoteService,
        meetings: MeetingService,
        tz: Callable[[], tzinfo],
        ledger: Ledger,
    ) -> None:
        self._tasks = tasks
        self._projects = projects
        self._people = people
        self._notes = notes
        self._meetings = meetings
        self._tz = tz
        self._ledger = ledger
        self._with: dict[str, str] = {}  # name -> person, for the tasks of this import

    def apply(self, plan: Plan) -> ImportResult:
        if not plan.ok:
            raise PposError("the files have problems; nothing was imported")
        result = ImportResult()
        self._with = {}
        ids: dict[Key, str] = {
            e.key: e.target_id
            for section in SECTIONS
            for e in plan.entries[section]
            if e.target_id is not None
        }
        try:
            self._run(plan, ids, result)
        except PposError as exc:
            result.failed = str(exc)
        finally:
            self._ledger.save()
        return result

    def _remember(self, e: Entry, new_id: str, ids: dict[Key, str], result: ImportResult) -> None:
        ids[e.key] = new_id
        self._ledger.put(*e.key, new_id)
        result.add(e.key[1])

    def _run(self, plan: Plan, ids: dict[Key, str], result: ImportResult) -> None:
        for e in plan.with_action("projects", "create"):
            d = e.data
            keys = ("emoji", "area", "kind", "next_step")
            fields: dict[str, Any] = {k: d[k] for k in keys if d.get(k)}
            if d.get("notes"):
                fields["description"] = d["notes"]
            self._remember(e, self._projects.create(d["name"], **fields).id, ids, result)
        for e in plan.with_action("people", "create"):
            d = e.data
            person = self._people.add(d["name"], d.get("role", "")).person
            if d.get("talking_points"):
                self._people.update(person.id, None, d["talking_points"])
            self._remember(e, person.id, ids, result)
        self._ledger.save()
        for e in plan.with_action("tasks", "create"):
            self._remember(e, self._create_task(e, ids), ids, result)
            self._ledger.save()
        for parent, i in plan.subtasks:
            self._create_subtask(parent, i, ids)
            result.subtasks += 1
        for dep in plan.dependencies:
            task_id = ids[dep.task.key]
            on = ids[dep.on_key] if dep.on_key else dep.on_id
            assert on is not None
            self._tasks.add_dependency(task_id, on)
            self._ledger.put(dep.task.key[0], "dependencies", f"{dep.task.key[2]}>{dep.on_ref}", on)
            result.dependencies += 1
        self._ledger.save()
        for e in plan.with_action("notes", "create"):
            d = e.data
            fields = {"kind": NoteKind(d.get("kind", "general")), "tags": d.get("tags", [])}
            if d.get("note_date"):
                fields["note_date"] = date.fromisoformat(d["note_date"])
            project_id = self._project_of(e, ids)
            if project_id:
                fields["project_id"] = project_id
            note = self._notes.create(d["title"], d["body"], **fields)
            self._remember(e, note.id, ids, result)
        self._ledger.save()
        for e in plan.with_action("meetings", "create"):
            d = e.data
            moment = parse_moment(d["start"])
            assert moment is not None
            meeting = self._meetings.log_call(
                d["title"],
                moment,
                d["minutes"],
                people=e.attendees,
                note=d.get("notes", ""),
                kind=MeetingKind(d.get("kind", "meeting")),
                project_id=self._project_of(e, ids),
            )
            self._remember(e, meeting.id, ids, result)
        self._ledger.save()

    @staticmethod
    def _project_of(e: Entry, ids: dict[Key, str]) -> str | None:
        return ids[e.project_key] if e.project_key else e.project_id

    def _completed_at(self, e: Entry) -> datetime | None:
        day = _str(e.data, "completed_on")
        return day_at_noon(date.fromisoformat(day), self._tz()) if day else None

    def _create_task(self, e: Entry, ids: dict[Key, str]) -> str:
        d = e.data
        status = TaskStatus(d.get("status", "backlog"))
        fields: dict[str, Any] = {}
        if d.get("notes"):
            fields["notes"] = d["notes"]
        if d.get("priority"):
            fields["priority"] = Priority(d["priority"])
        if d.get("kind"):
            fields["kind"] = TaskKind(d["kind"])
        for name in ("estimate_minutes", "tags"):
            if d.get(name) is not None:
                fields[name] = d[name]
        if d.get("due_date"):
            fields["due_date"] = date.fromisoformat(d["due_date"])
        project_id = self._project_of(e, ids)
        if project_id:
            fields["project_id"] = project_id
        if d.get("repeat") and status != TaskStatus.DONE:
            rule = repeat_rule(d["repeat"])
            assert rule is not None
            fields["recurrence"] = rule
        day = date.fromisoformat(d["scheduled_date"]) if d.get("scheduled_date") else None
        if e.attendees:
            name = e.attendees[0]
            if (who := self._with.get(_name_key(name))) is None:
                who = self._with[_name_key(name)] = self._people.add(name).person.id
            fields["with_person_id"] = who
        task = self._tasks.create(
            d["title"],
            status=status,
            scheduled_date=day,
            completed_at=self._completed_at(e),
            **fields,
        )
        if d.get("start_time") and day is not None and status != TaskStatus.DONE:
            self._tasks.timebox(task.id, day, d["start_time"])
        return task.id

    def _create_subtask(self, parent: Entry, index: int, ids: dict[Key, str]) -> None:
        sub = parent.data["subtasks"][index]
        done = bool(sub.get("done"))
        fields: dict[str, Any] = {}
        project_id = self._project_of(parent, ids)
        if project_id:
            fields["project_id"] = project_id
        made = self._tasks.create(
            sub["title"],
            status=TaskStatus.DONE if done else TaskStatus.BACKLOG,
            completed_at=self._completed_at(parent) if done else None,
            parent_id=ids[parent.key],
            **fields,
        )
        self._ledger.put(parent.key[0], "subtasks", f"{parent.key[2]}#{index}", made.id)
