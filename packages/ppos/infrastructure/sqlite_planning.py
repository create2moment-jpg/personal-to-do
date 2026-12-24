"""SQLite repositories for Phase 2/3: settings, sprints, weekly plans, meetings."""

from __future__ import annotations

import json
import re
import sqlite3
from datetime import date, datetime, timezone
from typing import Any

from ppos.domain.meetings import (
    Attendance,
    Meeting,
    MeetingKind,
    MeetingSeries,
    Person,
    PrepareDraft,
    Topic,
)
from ppos.domain.planning import ScopeEvent, Sprint, SprintStatus, WeeklyObjective, WeeklyPlan
from ppos.infrastructure.row_snapshot import capture, reinstate
from ppos.shared.clock import new_id


def _ts(v: datetime | None) -> str | None:
    return v.astimezone(timezone.utc).isoformat() if v else None


def _dt(v: str | None) -> datetime | None:
    return datetime.fromisoformat(v) if v else None


def _req(v: str | None) -> datetime:
    d = _dt(v)
    assert d is not None
    return d


_KEPT_LINKS = "kept_links"  # not a setting: see application.kept_links


class SqliteSettingsRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def all(self) -> dict[str, Any]:
        return {
            r["key"]: json.loads(r["value"])
            for r in self._c.execute(
                "SELECT key, value FROM workspace_settings WHERE key <> ?", (_KEPT_LINKS,)
            )
        }

    def kept_links(self) -> Any:
        """As stored, unchecked (``application/kept_links.py`` reads any other shape as empty)."""
        row = self._c.execute(
            "SELECT value FROM workspace_settings WHERE key = ?", (_KEPT_LINKS,)
        ).fetchone()
        try:
            return json.loads(row["value"]) if row else {}
        except ValueError:
            return None

    def set_kept_links(self, value: dict[str, Any]) -> None:
        self.set_many({_KEPT_LINKS: value})

    def set_many(self, values: dict[str, Any]) -> None:
        now = datetime.now(timezone.utc).isoformat()
        for key, value in values.items():
            self._c.execute(
                "INSERT INTO workspace_settings (key, value, updated_at) VALUES (?,?,?)"
                " ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                (key, json.dumps(value), now),
            )

    def ai_config(self) -> dict[str, Any] | None:
        r = self._c.execute("SELECT value FROM ai_settings WHERE id = 1").fetchone()
        return json.loads(r["value"]) if r else None

    def set_ai_config(self, value: dict[str, Any]) -> None:
        self._c.execute(
            "INSERT INTO ai_settings (id, value, updated_at) VALUES (1, ?, ?)"
            " ON CONFLICT (id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            (json.dumps(value), datetime.now(timezone.utc).isoformat()),
        )


class SqliteSprintRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    @staticmethod
    def _from(r: sqlite3.Row) -> Sprint:
        return Sprint(
            id=r["id"],
            name=r["name"],
            goal=r["goal"],
            start_date=date.fromisoformat(r["start_date"]),
            end_date=date.fromisoformat(r["end_date"]),
            status=SprintStatus(r["status"]),
            review_summary=r["review_summary"],
            review_lessons=r["review_lessons"],
            created_at=_req(r["created_at"]),
            updated_at=_req(r["updated_at"]),
            completed_at=_dt(r["completed_at"]),
        )

    def add(self, s: Sprint) -> None:
        self._c.execute(
            "INSERT INTO sprints (id, name, goal, start_date, end_date, status, review_summary,"
            " review_lessons, created_at, updated_at, completed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (
                s.id,
                s.name,
                s.goal,
                s.start_date.isoformat(),
                s.end_date.isoformat(),
                s.status.value,
                s.review_summary,
                s.review_lessons,
                _ts(s.created_at),
                _ts(s.updated_at),
                _ts(s.completed_at),
            ),
        )

    def update(self, s: Sprint) -> None:
        self._c.execute(
            "UPDATE sprints SET name=?, goal=?, start_date=?, end_date=?, status=?, review_summary=?,"
            " review_lessons=?, updated_at=?, completed_at=? WHERE id=?",
            (
                s.name,
                s.goal,
                s.start_date.isoformat(),
                s.end_date.isoformat(),
                s.status.value,
                s.review_summary,
                s.review_lessons,
                _ts(s.updated_at),
                _ts(s.completed_at),
                s.id,
            ),
        )

    def get(self, sprint_id: str) -> Sprint | None:
        r = self._c.execute("SELECT * FROM sprints WHERE id = ?", (sprint_id,)).fetchone()
        return self._from(r) if r else None

    def find(self) -> list[Sprint]:
        return [
            self._from(r) for r in self._c.execute("SELECT * FROM sprints ORDER BY start_date DESC")
        ]

    def delete(self, sprint_id: str) -> None:
        self._c.execute("DELETE FROM sprints WHERE id = ?", (sprint_id,))

    def add_scope_event(self, ev: ScopeEvent) -> None:
        self._c.execute(
            "INSERT INTO sprint_scope_events (sprint_id, task_id, action, commitment, after_start, at)"
            " VALUES (?,?,?,?,?,?)",
            (ev.sprint_id, ev.task_id, ev.action, ev.commitment, int(ev.after_start), _ts(ev.at)),
        )

    def scope_events(self, sprint_id: str) -> list[ScopeEvent]:
        rows = self._c.execute(
            "SELECT * FROM sprint_scope_events WHERE sprint_id = ? ORDER BY id", (sprint_id,)
        )
        return [
            ScopeEvent(
                r["sprint_id"],
                r["task_id"],
                r["action"],
                r["commitment"],
                bool(r["after_start"]),
                _req(r["at"]),
            )
            for r in rows
        ]


class SqliteWeeklyPlanRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def get(self, week_start: date) -> WeeklyPlan | None:
        r = self._c.execute(
            "SELECT * FROM weekly_plans WHERE week_start = ?", (week_start.isoformat(),)
        ).fetchone()
        if r is None:
            return None
        return WeeklyPlan(
            week_start=week_start,
            objectives=[WeeklyObjective(**o) for o in json.loads(r["objectives"])],
            notes=r["notes"],
            review_wins=r["review_wins"],
            review_lessons=r["review_lessons"],
            review_risks=r["review_risks"],
            review_next_focus=r["review_next_focus"],
            review_completed_at=_dt(r["review_completed_at"]),
            updated_at=_dt(r["updated_at"]),
        )

    def upsert(self, p: WeeklyPlan) -> None:
        self._c.execute(
            "INSERT INTO weekly_plans (week_start, objectives, notes, review_wins, review_lessons,"
            " review_risks, review_next_focus, review_completed_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)"
            " ON CONFLICT (week_start) DO UPDATE SET objectives=excluded.objectives, notes=excluded.notes,"
            " review_wins=excluded.review_wins, review_lessons=excluded.review_lessons,"
            " review_risks=excluded.review_risks, review_next_focus=excluded.review_next_focus,"
            " review_completed_at=excluded.review_completed_at, updated_at=excluded.updated_at",
            (
                p.week_start.isoformat(),
                json.dumps([o.__dict__ for o in p.objectives]),
                p.notes,
                p.review_wins,
                p.review_lessons,
                p.review_risks,
                p.review_next_focus,
                _ts(p.review_completed_at),
                _ts(p.updated_at),
            ),
        )


class _NamedRepository:
    table = ""

    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def _rows(self) -> list[sqlite3.Row]:
        return self._c.execute(f"SELECT * FROM {self.table} ORDER BY lower(name)").fetchall()

    def _get_or_create(self, name: str) -> tuple[str, str, datetime]:
        clean = " ".join(name.split())
        r = self._c.execute(
            f"SELECT * FROM {self.table} WHERE lower(name) = lower(?)", (clean,)
        ).fetchone()
        if r:
            return r["id"], r["name"], _req(r["created_at"])
        now = datetime.now(timezone.utc)
        pid = new_id()
        self._c.execute(
            f"INSERT INTO {self.table} (id, name, created_at) VALUES (?,?,?)",
            (pid, clean, _ts(now)),
        )
        return pid, clean, now


class SqlitePeopleRepository(_NamedRepository):
    table = "people"

    def get_or_create(self, name: str) -> Person:
        return Person(*self._get_or_create(name))

    def find(self) -> list[Person]:
        return [Person(r["id"], r["name"], _req(r["created_at"])) for r in self._rows()]

    def delete(self, person_id: str) -> None:
        self._c.execute("DELETE FROM people WHERE id = ?", (person_id,))

    def snapshot(self, person_id: str) -> dict[str, Any] | None:
        """The person with their profile and meeting links, for Undo (series keep the id)."""
        return capture(self._c, "people", person_id)

    def reinstate(self, snap: dict[str, Any]) -> list[str]:
        return reinstate(self._c, snap)

    def rename(self, person_id: str, name: str) -> bool:
        """Rename; False when another person already has that name (case-insensitive)."""
        clash = self._c.execute(
            "SELECT 1 FROM people WHERE lower(name) = lower(?) AND id <> ?", (name, person_id)
        ).fetchone()
        if clash:
            return False
        self._c.execute("UPDATE people SET name = ? WHERE id = ?", (name, person_id))
        return True

    def get(self, person_id: str) -> Person | None:
        r = self._c.execute("SELECT * FROM people WHERE id = ?", (person_id,)).fetchone()
        return Person(r["id"], r["name"], _req(r["created_at"])) if r else None

    def profile(self, person_id: str) -> tuple[str, str]:
        r = self._c.execute(
            "SELECT role, talking_points FROM person_profiles WHERE person_id = ?", (person_id,)
        ).fetchone()
        return (r["role"], r["talking_points"]) if r else ("", "")

    def set_profile(self, person_id: str, role: str, talking_points: str, at: str) -> None:
        self._c.execute(
            "INSERT INTO person_profiles (person_id, role, talking_points, updated_at)"
            " VALUES (?,?,?,?) ON CONFLICT (person_id) DO UPDATE SET role = excluded.role,"
            " talking_points = excluded.talking_points, updated_at = excluded.updated_at",
            (person_id, role, talking_points, at),
        )


class SqliteTopicRepository(_NamedRepository):
    table = "topics"

    def get_or_create(self, name: str) -> Topic:
        return Topic(*self._get_or_create(name))

    def find(self) -> list[Topic]:
        return [Topic(r["id"], r["name"], _req(r["created_at"])) for r in self._rows()]


_MEETING_COLS = (
    "id, source, external_key, series_key, kind, title, start_at, end_at, all_day, location, organizer,"
    " cancelled, status, attended_minutes, rating, note, topic_id, created_at, updated_at,"
    " source_cancelled"
)
# Reading: a meeting of a series has the series' project unless it was changed itself
_MEETING_SELECT = (
    f"{_MEETING_COLS}, project_own, CASE WHEN project_own THEN project_id ELSE"
    " (SELECT s.project_id FROM meeting_series s WHERE s.series_key = meetings.series_key)"
    " END AS project_id"
)


class SqliteMeetingRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def _from(self, r: sqlite3.Row, people: dict[str, list[str]]) -> Meeting:
        return Meeting(
            id=r["id"],
            source=r["source"],
            external_key=r["external_key"],
            series_key=r["series_key"],
            kind=MeetingKind(r["kind"]),
            title=r["title"],
            start_at=_req(r["start_at"]),
            end_at=_req(r["end_at"]),
            all_day=bool(r["all_day"]),
            location=r["location"],
            organizer=r["organizer"],
            cancelled=bool(r["cancelled"]),
            source_cancelled=bool(r["source_cancelled"]),
            status=Attendance(r["status"]) if r["status"] else None,
            attended_minutes=r["attended_minutes"],
            rating=r["rating"],
            note=r["note"],
            topic_id=r["topic_id"],
            created_at=_req(r["created_at"]),
            updated_at=_req(r["updated_at"]),
            people_ids=people.get(r["id"], []),
            project_id=r["project_id"],
            project_own=bool(r["project_own"]),
        )

    def _people_for(self, ids: list[str]) -> dict[str, list[str]]:
        out: dict[str, list[str]] = {}
        for i in range(0, len(ids), 500):
            chunk = ids[i : i + 500]
            q = f"SELECT meeting_id, person_id FROM meeting_people WHERE meeting_id IN ({','.join('?' * len(chunk))})"
            for r in self._c.execute(q, chunk):
                out.setdefault(r[0], []).append(r[1])
        return out

    def prepare_drafts(
        self, column: str | None = None, ident: str | None = None
    ) -> list[PrepareDraft]:
        """The boxes that hold something, oldest first: all, or one meeting's or person's."""
        assert column in (None, "meeting_id", "person_id")
        where = f" WHERE {column} = ?" if column else ""
        rows = self._c.execute(
            "SELECT meeting_id, person_id, audience, names, text FROM prepare_drafts"
            f"{where} ORDER BY updated_at, rowid",
            (ident,) if column else (),
        ).fetchall()
        return [
            PrepareDraft(
                "meeting_id" if r[0] else "person_id",
                r[0] or r[1],
                r[4],
                frozenset(x for x in r[2].split("+") if x),
                tuple(json.loads(r[3])),
            )
            for r in rows
        ]

    def set_prepare_draft(self, draft: PrepareDraft, at: datetime) -> None:
        """Stored, or removed when there is no text."""
        column = "meeting_id" if draft.column == "meeting_id" else "person_id"
        audience = "+".join(sorted(draft.people))
        self._c.execute(
            f"DELETE FROM prepare_drafts WHERE {column} = ? AND audience = ?",
            (draft.ident, audience),
        )
        if draft.text:
            self._c.execute(
                f"INSERT INTO prepare_drafts ({column}, audience, names, text, updated_at)"
                " VALUES (?, ?, ?, ?, ?)",
                (draft.ident, audience, json.dumps(list(draft.names)), draft.text, _ts(at)),
            )

    def earlier(
        self,
        before: datetime,
        series_key: str | None = None,
        person_id: str | None = None,
        project_id: str | None = None,
        limit: int = 100,
    ) -> list[Meeting]:
        """Meetings that began before ``before``, newest first, of one series, with one person, or
        of one project (its series' project counts)."""
        if series_key:
            where, args = "series_key = ?", [series_key]
        elif person_id:
            where = "id IN (SELECT meeting_id FROM meeting_people WHERE person_id = ?)"
            args = [person_id]
        elif project_id:
            where = (
                "((project_own AND project_id = ?) OR (NOT project_own AND series_key IN"
                " (SELECT series_key FROM meeting_series WHERE project_id = ?)))"
            )
            args = [project_id, project_id]
        else:
            return []
        rows = self._c.execute(
            f"SELECT {_MEETING_SELECT} FROM meetings WHERE {where} AND start_at < ?"
            " AND cancelled = 0 AND source_cancelled = 0 ORDER BY start_at DESC LIMIT ?",
            [*args, _ts(before), limit],
        ).fetchall()
        people = self._people_for([r["id"] for r in rows])
        return [self._from(r, people) for r in rows]

    def add(self, m: Meeting) -> None:
        self._c.execute(
            f"INSERT INTO meetings ({_MEETING_COLS}, project_id, project_own)"
            f" VALUES ({','.join('?' * 22)})",
            (
                m.id,
                m.source,
                m.external_key,
                m.series_key,
                m.kind.value,
                m.title,
                _ts(m.start_at),
                _ts(m.end_at),
                int(m.all_day),
                m.location,
                m.organizer,
                int(m.cancelled),
                m.status.value if m.status else None,
                m.attended_minutes,
                m.rating,
                m.note,
                m.topic_id,
                _ts(m.created_at),
                _ts(m.updated_at),
                int(m.source_cancelled),
                m.project_id if m.project_own else None,
                int(m.project_own),
            ),
        )
        self.set_people(m.id, m.people_ids)

    def update(self, m: Meeting) -> None:
        self._c.execute(
            "UPDATE meetings SET kind=?, title=?, start_at=?, end_at=?, all_day=?, location=?, organizer=?,"
            " cancelled=?, status=?, attended_minutes=?, rating=?, note=?, topic_id=?, series_key=?,"
            " project_id=?, project_own=?, updated_at=? WHERE id=?",
            (
                m.kind.value,
                m.title,
                _ts(m.start_at),
                _ts(m.end_at),
                int(m.all_day),
                m.location,
                m.organizer,
                int(m.cancelled),
                m.status.value if m.status else None,
                m.attended_minutes,
                m.rating,
                m.note,
                m.topic_id,
                m.series_key,
                m.project_id if m.project_own else None,
                int(m.project_own),
                _ts(m.updated_at),
                m.id,
            ),
        )
        self.set_people(m.id, m.people_ids)

    def upsert_imported(self, m: Meeting, import_source: str | None = None) -> str | None:
        """Insert, or refresh only the imported columns.

        Returns "created", "updated", or None when a cancelled event has nothing stored
        to cancel. A cancelled event marks the stored meeting cancelled in the source and
        leaves your notes, people and rating alone.
        """
        r = self._c.execute(
            "SELECT id FROM meetings WHERE external_key = ?", (m.external_key,)
        ).fetchone()
        if r is None and m.external_key and m.series_key:
            r = self._legacy_occurrence(m)
        if m.source_cancelled:
            if r is None:
                return None
            self._c.execute(
                "UPDATE meetings SET source_cancelled=1, cancelled=0, import_source=?,"
                " updated_at=? WHERE id=?",
                (import_source, _ts(m.updated_at), r["id"]),
            )
            return "updated"
        if r is None:
            self.add(m)
            self._c.execute(
                "UPDATE meetings SET import_source = ? WHERE id = ?", (import_source, m.id)
            )
            return "created"
        self._c.execute(
            "UPDATE meetings SET title=?, start_at=?, end_at=?, all_day=?, location=?, organizer=?,"
            " series_key=?, cancelled=0, source_cancelled=0, import_source=?, updated_at=?"
            " WHERE id=?",
            (
                m.title,
                _ts(m.start_at),
                _ts(m.end_at),
                int(m.all_day),
                m.location,
                m.organizer,
                m.series_key,
                import_source,
                _ts(m.updated_at),
                r["id"],
            ),
        )
        return "updated"

    def _legacy_occurrence(self, m: Meeting) -> sqlite3.Row | None:
        """An occurrence stored under the old key ``UID|<start as UTC timestamp>``.

        Occurrences are now keyed by UID + date. A stored one on the same date (within a
        day, for timezones) is the same occurrence even if the series' time changed; it is
        re-keyed so later imports match it directly.
        """
        uid, _, day = (m.external_key or "").rpartition("|")
        if not uid or not re.fullmatch(r"\d{4}-\d\d-\d\d", day):
            return None
        d = date.fromisoformat(day)
        rows = self._c.execute(
            "SELECT id, external_key, start_at FROM meetings WHERE source = 'ics'"
            " AND series_key = ?",
            (m.series_key,),
        ).fetchall()
        legacy: list[tuple[int, sqlite3.Row]] = []
        for r in rows:
            head, _, tail = (r["external_key"] or "").rpartition("|")
            if head == uid and re.fullmatch(r"\d{4}-\d\d-\d\dT.*", tail):
                off = abs((date.fromisoformat(tail[:10]) - d).days)
                if off <= 1:
                    legacy.append((off, r))
        if not legacy:
            return None
        nearest = min(off for off, _ in legacy)  # the same date first; a neighbour only for zones
        best = min(
            (r for off, r in legacy if off == nearest),
            key=lambda r: abs(datetime.fromisoformat(r["start_at"]) - m.start_at),
        )
        self._c.execute(
            "UPDATE meetings SET external_key = ? WHERE id = ?", (m.external_key, best["id"])
        )
        return best

    def missing_from_import(
        self, import_source: str, keep_keys: set[str], after: datetime, end: datetime
    ) -> list[Meeting]:
        """Future meetings from this same source that a new file no longer lists.

        Nothing that started before ``after`` is a candidate. Meetings you rated, noted
        or gave people/a topic/an attendance choice are returned too; the caller marks
        those cancelled (keeping what you wrote) instead of hiding them.
        """
        rows = self._c.execute(
            f"SELECT {_MEETING_SELECT} FROM meetings WHERE source = 'ics' AND cancelled = 0"
            " AND source_cancelled = 0 AND import_source = ? AND start_at >= ? AND start_at < ?"
            " ORDER BY start_at",
            (import_source, _ts(after), _ts(end)),
        ).fetchall()
        gone = [r for r in rows if r["external_key"] not in keep_keys]
        people = self._people_for([r["id"] for r in gone])
        return [self._from(r, people) for r in gone]

    def cancel(self, meeting_ids: list[str]) -> int:
        for mid in meeting_ids:
            self._c.execute("UPDATE meetings SET cancelled = 1 WHERE id = ?", (mid,))
        return len(meeting_ids)

    def mark_source_cancelled(self, meeting_ids: list[str]) -> int:
        for mid in meeting_ids:
            self._c.execute("UPDATE meetings SET source_cancelled = 1 WHERE id = ?", (mid,))
        return len(meeting_ids)

    def restore(self, meeting_id: str) -> bool:
        cur = self._c.execute("UPDATE meetings SET cancelled = 0 WHERE id = ?", (meeting_id,))
        return cur.rowcount > 0

    def get(self, meeting_id: str) -> Meeting | None:
        r = self._c.execute(
            f"SELECT {_MEETING_SELECT} FROM meetings WHERE id = ?", (meeting_id,)
        ).fetchone()
        return self._from(r, self._people_for([meeting_id])) if r else None

    def find(
        self, start: datetime, end: datetime, include_cancelled: bool = False
    ) -> list[Meeting]:
        sql = f"SELECT {_MEETING_SELECT} FROM meetings WHERE start_at >= ? AND start_at < ?"
        if not include_cancelled:
            sql += " AND cancelled = 0"
        rows = self._c.execute(sql + " ORDER BY start_at", (_ts(start), _ts(end))).fetchall()
        people = self._people_for([r["id"] for r in rows])
        return [self._from(r, people) for r in rows]

    def delete(self, meeting_id: str) -> None:
        self._c.execute("DELETE FROM meetings WHERE id = ?", (meeting_id,))

    # ---- the note of a meeting (B-119)
    def note_of(self, meeting_id: str) -> tuple[str, str] | None:
        """(note id, "live", "trash" or "gone")."""
        r = self._c.execute(
            "SELECT m.note_id, EXISTS(SELECT 1 FROM notes n WHERE n.id = m.note_id),"
            " EXISTS(SELECT 1 FROM note_trash t WHERE t.id = m.note_id)"
            " FROM meeting_notes m WHERE m.meeting_id = ?",
            (meeting_id,),
        ).fetchone()
        return (r[0], "live" if r[1] else "trash" if r[2] else "gone") if r else None

    def link_note(self, meeting_id: str, note_id: str) -> None:
        self._c.execute(
            "INSERT OR REPLACE INTO meeting_notes (meeting_id, note_id) VALUES (?, ?)",
            (meeting_id, note_id),
        )

    def meeting_of_note(self, note_id: str) -> str | None:
        r = self._c.execute(
            "SELECT meeting_id FROM meeting_notes WHERE note_id = ?", (note_id,)
        ).fetchone()
        return str(r[0]) if r else None

    def live_notes(self) -> dict[str, str]:
        rows = self._c.execute(
            "SELECT m.meeting_id, m.note_id FROM meeting_notes m JOIN notes n ON n.id = m.note_id"
        )
        return {r[0]: r[1] for r in rows}

    def with_note(self) -> set[str]:
        """Meetings that have a note, also one in the trash: they are the owner's, never removed."""
        rows = self._c.execute(
            "SELECT meeting_id FROM meeting_notes WHERE note_id IN"
            " (SELECT id FROM notes UNION ALL SELECT id FROM note_trash)"
        )
        return {r[0] for r in rows}

    def noted_before(
        self, meeting_id: str, before: datetime, series_key: str | None, person_id: str | None
    ) -> set[str]:
        """Notes of earlier meetings of the series, or of earlier 1:1s with the person. It reads
        the meetings that have a note, however many others there are."""
        rows = self._c.execute(
            "SELECT mn.note_id FROM meeting_notes mn"
            " JOIN meetings m ON m.id = mn.meeting_id JOIN notes n ON n.id = mn.note_id"
            " WHERE m.id <> ?1 AND m.cancelled = 0 AND m.start_at < ?2 AND (m.series_key = ?3"
            "  OR (?4 IS NOT NULL"
            "   AND (SELECT count(*) FROM meeting_people p WHERE p.meeting_id = m.id) = 1"
            "   AND EXISTS (SELECT 1 FROM meeting_people p"
            "    WHERE p.meeting_id = m.id AND p.person_id = ?4)))",
            (meeting_id, _ts(before), series_key, person_id),
        )
        return {r[0] for r in rows}

    def move_note(self, from_meeting: str, to_meeting: str) -> None:
        self._c.execute(
            "UPDATE meeting_notes SET meeting_id = ? WHERE meeting_id = ?",
            (to_meeting, from_meeting),
        )

    def unlink_note(self, meeting_id: str) -> None:
        self._c.execute("DELETE FROM meeting_notes WHERE meeting_id = ?", (meeting_id,))

    def same_event(self, uid: str) -> list[Meeting]:
        """The stored meetings of one calendar entry: ``uid`` alone, or one per date."""
        rows = self._c.execute(
            f"SELECT {_MEETING_SELECT} FROM meetings WHERE source = 'ics' AND external_key = ?1"
            f" UNION ALL SELECT {_MEETING_SELECT} FROM meetings WHERE source = 'ics'"
            " AND external_key > ?1 || '|' AND external_key < ?1 || '}'"  # '}' follows '|'
            " ORDER BY start_at",
            (uid,),
        ).fetchall()
        people = self._people_for([r["id"] for r in rows])
        return [self._from(r, people) for r in rows]

    def cancelled_ids(self) -> set[str]:
        rows = self._c.execute(
            "SELECT id FROM meetings WHERE source = 'ics' AND (cancelled = 1 OR source_cancelled = 1)"
        )
        return {r[0] for r in rows}

    def add_offer(self, meeting_id: str, from_meeting: str) -> None:
        self._c.execute(
            "INSERT OR REPLACE INTO meeting_offers (meeting_id, from_meeting) VALUES (?, ?)",
            (meeting_id, from_meeting),
        )

    def offers(self) -> list[tuple[str, str, str, datetime]]:
        """(meeting, old meeting, its title, its start) of the offers that still stand: the old one
        is still cancelled and has its note, the new one is on and has none (not in the trash
        either: a meeting's own note stays its own)."""
        rows = self._c.execute(
            "SELECT m.id, old.id, old.title, old.start_at FROM meeting_offers o"
            " JOIN meetings old ON old.id = o.from_meeting JOIN meetings m ON m.id = o.meeting_id"
            " JOIN meeting_notes mn ON mn.meeting_id = old.id JOIN notes n ON n.id = mn.note_id"
            " WHERE m.cancelled = 0 AND m.source_cancelled = 0"
            " AND (old.cancelled = 1 OR old.source_cancelled = 1)"
            " AND NOT EXISTS (SELECT 1 FROM meeting_notes x WHERE x.meeting_id = m.id"
            "  AND (x.note_id IN (SELECT id FROM notes) OR x.note_id IN (SELECT id FROM note_trash)))"
        )
        return [(r[0], r[1], r[2], _req(r[3])) for r in rows]

    def noteless_cancelled(self, import_source: str) -> list[Meeting]:
        """Cancelled in the calendar, linked to a note that has been deleted for good."""
        rows = self._c.execute(
            f"SELECT {_MEETING_SELECT} FROM meetings WHERE source = 'ics' AND source_cancelled = 1"
            " AND cancelled = 0 AND import_source = ? AND id IN (SELECT meeting_id"
            " FROM meeting_notes WHERE note_id NOT IN (SELECT id FROM notes)"
            " AND note_id NOT IN (SELECT id FROM note_trash))",
            (import_source,),
        ).fetchall()
        people = self._people_for([r["id"] for r in rows])
        return [self._from(r, people) for r in rows]

    def series_templates(self) -> dict[str, str]:
        rows = self._c.execute("SELECT series_key, template_id FROM series_templates")
        return {r[0]: r[1] for r in rows}

    def set_series_template(self, series_key: str, template_id: str | None) -> None:
        self._c.execute("DELETE FROM series_templates WHERE series_key = ?", (series_key,))
        if template_id:
            self._c.execute(
                "INSERT INTO series_templates (series_key, template_id) VALUES (?, ?)",
                (series_key, template_id),
            )

    def set_people(self, meeting_id: str, people_ids: list[str]) -> None:
        self._c.execute("DELETE FROM meeting_people WHERE meeting_id = ?", (meeting_id,))
        for pid in dict.fromkeys(people_ids):
            self._c.execute(
                "INSERT INTO meeting_people (meeting_id, person_id) VALUES (?,?)", (meeting_id, pid)
            )

    def link_attendees(self, external_key: str, people_ids: list[str]) -> None:
        """Link people found among a calendar event's attendees to its stored meeting, but only when
        the meeting has no people yet (a link you removed is never put back)."""
        r = self._c.execute(
            "SELECT id FROM meetings WHERE external_key = ?", (external_key,)
        ).fetchone()
        if r is None:
            return
        has = self._c.execute(
            "SELECT 1 FROM meeting_people WHERE meeting_id = ? LIMIT 1", (r["id"],)
        ).fetchone()
        if has is None:
            self.set_people(r["id"], people_ids)

    # --- series -----------------------------------------------------------
    @staticmethod
    def _series_from(r: sqlite3.Row) -> MeetingSeries:
        return MeetingSeries(
            series_key=r["series_key"],
            title=r["title"],
            cadence=r["cadence"],
            default_status=r["default_status"],
            topic_id=r["topic_id"],
            rating=r["rating"],
            notes=r["notes"],
            updated_at=_req(r["updated_at"]),
            source=r["source"],
            plan=json.loads(r["plan"]) if r["plan"] else None,
            people_ids=json.loads(r["people"] or "[]"),
            project_id=r["project_id"],
        )

    def upsert_series(self, key: str, title: str, cadence: str | None) -> None:
        self._c.execute(
            "INSERT INTO meeting_series (series_key, title, cadence, updated_at) VALUES (?,?,?,?)"
            " ON CONFLICT (series_key) DO UPDATE SET title = excluded.title, cadence = excluded.cadence",
            (key, title, cadence, datetime.now(timezone.utc).isoformat()),
        )

    def update_series(self, s: MeetingSeries) -> None:
        self._c.execute(
            "UPDATE meeting_series SET default_status=?, topic_id=?, rating=?, notes=?, people=?,"
            " project_id=?, updated_at=? WHERE series_key=?",
            (
                s.default_status,
                s.topic_id,
                s.rating,
                s.notes,
                json.dumps(s.people_ids),
                s.project_id,
                _ts(s.updated_at),
                s.series_key,
            ),
        )

    def set_series_plan(
        self, key: str, title: str, cadence: str, plan: dict[str, Any] | None
    ) -> None:
        self._c.execute(
            "INSERT INTO meeting_series (series_key, title, cadence, source, plan, updated_at)"
            " VALUES (?,?,?, 'app', ?, ?) ON CONFLICT (series_key) DO UPDATE SET"
            " title = excluded.title, cadence = excluded.cadence, plan = excluded.plan,"
            " updated_at = excluded.updated_at",
            (
                key,
                title,
                cadence,
                json.dumps(plan) if plan else None,
                _ts(datetime.now(timezone.utc)),
            ),
        )

    def delete_series(self, key: str) -> None:
        self._c.execute("DELETE FROM meeting_series WHERE series_key = ?", (key,))

    def occurrences(self, key: str) -> list[Meeting]:
        rows = self._c.execute(
            f"SELECT {_MEETING_SELECT} FROM meetings WHERE series_key = ? ORDER BY start_at", (key,)
        ).fetchall()
        people = self._people_for([r["id"] for r in rows])
        return [self._from(r, people) for r in rows]

    def series(self) -> dict[str, MeetingSeries]:
        return {
            r["series_key"]: self._series_from(r)
            for r in self._c.execute("SELECT * FROM meeting_series")
        }

    def get_series(self, key: str) -> MeetingSeries | None:
        r = self._c.execute("SELECT * FROM meeting_series WHERE series_key = ?", (key,)).fetchone()
        return self._series_from(r) if r else None

    # --- imports ----------------------------------------------------------
    def record_import(
        self, filename: str, window: tuple[datetime, datetime], events: int, series: int
    ) -> None:
        self._c.execute(
            "INSERT INTO calendar_imports (id, filename, imported_at, window_start, window_end, events, series)"
            " VALUES (?,?,?,?,?,?,?)",
            (
                new_id(),
                filename,
                datetime.now(timezone.utc).isoformat(),
                _ts(window[0]),
                _ts(window[1]),
                events,
                series,
            ),
        )

    def last_import(self) -> dict[str, Any] | None:
        r = self._c.execute(
            "SELECT * FROM calendar_imports ORDER BY imported_at DESC LIMIT 1"
        ).fetchone()
        return dict(r) if r else None
