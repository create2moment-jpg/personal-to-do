"""Reminders: what was said already, and whether the app itself can say something."""

from __future__ import annotations

from ppos_api.answers import Answer


class ReminderPrefsOut(Answer):
    enabled: bool
    meetings: bool
    meeting_lead: int
    timeboxes: bool
    due_today: bool
    renewals: bool
    desktop: bool


class RemindersHereOut(Answer):
    told: list[str]
    hinted: list[str]
    desktop: bool
    quiet: bool
    problem: str
    prefs: ReminderPrefsOut | None


class ReminderTestOut(Answer):
    problem: str
