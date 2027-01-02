"""Desktop notifications while the app's page is closed (B-205).

The page says every half minute whether it can reach the owner itself. While one can, or something
is being presented, this says nothing. What either has said is kept in one small file in the cache
(keys only, no names), so nothing is said twice, also after a restart."""

from __future__ import annotations

import contextlib
import json
import logging
import threading
import time
from collections.abc import Callable, Iterable
from dataclasses import asdict, dataclass, fields
from pathlib import Path
from typing import Literal, Protocol

from ppos.application.daily import DayService
from ppos.application.renewals import RenewalService
from ppos.domain.reminders import (
    LEADS,
    LOOK,
    TITLE,
    Hint,
    ReminderPrefs,
    due_hints,
    renewal_hints,
)
from ppos.domain.settings import WorkspaceSettings
from ppos.domain.tasks import TaskStatus
from ppos.shared.clock import Clock

log = logging.getLogger("ppos.reminders")

Can = Literal["yes", "no", "quiet", "gone"]
HOLDS_S = 150.0  # a page in the background may be let to speak only once a minute
KEPT = 300  # keys remembered


class Notifier(Protocol):
    def problem(self) -> str:
        """Why nothing can be shown here; empty when it can."""
        ...

    def show(self, title: str, text: str) -> bool: ...


@dataclass(frozen=True)
class Here:
    told: list[str]  # said with its details, in a page
    hinted: list[str]  # only pointed at, on the desktop
    desktop: bool  # the app will say it, if the page cannot
    quiet: bool  # something is being presented: nothing may come over it
    problem: str
    prefs: ReminderPrefs | None  # as last saved by a page; none yet


class DesktopReminders:
    def __init__(
        self,
        days: DayService,
        renewals: RenewalService,
        settings: Callable[[], WorkspaceSettings],
        clock: Clock,
        path: Path,
        notifier: Notifier,
        tick: Callable[[], float] = time.monotonic,
    ) -> None:
        self._days = days
        self._renewals = renewals
        self._settings = settings
        self._clock = clock
        self._path = path
        self._notifier = notifier
        self._tick = tick
        self._lock = threading.Lock()
        # the page is usually opened together with the app: it gets the first word
        self._pages: dict[str, tuple[float, bool]] = {"": (tick() + HOLDS_S, False)}
        self._told: list[str] = []
        self._hinted: list[str] = []
        self._prefs: ReminderPrefs | None = None
        self._failed = False
        self._load()

    # ------------------------------------------------------------------ what a page says

    def here(self, page: str, can: Can) -> Here:
        with self._lock:
            self._pages.pop("", None)
            self._pages.pop(page, None)
            if can in ("yes", "quiet"):
                self._pages[page] = (self._tick() + HOLDS_S, can == "quiet")
            self._tidy()
            quiet = any(q for _, q in self._pages.values())
            problem = self._notifier.problem()
            wanted = (self._prefs or ReminderPrefs()).desktop
            desktop = wanted and not problem and not quiet
            return Here(list(self._told), list(self._hinted), desktop, quiet, problem, self._prefs)

    def told(self, keys: Iterable[str]) -> None:
        with self._lock:
            new = [k for k in keys if k not in self._told]
            if new:
                self._told = [*self._told, *new][-KEPT:]
                self._save()

    def set_prefs(self, prefs: ReminderPrefs) -> None:
        with self._lock:
            if prefs != self._prefs:
                self._prefs = prefs
                self._save()

    def test(self) -> str:
        """Show one now; returns what is wrong, or nothing."""
        if problem := self._notifier.problem():
            return problem
        return "" if self._notifier.show(TITLE, LOOK) else "The desktop did not take it."

    # --------------------------------------------------------------- what the app says itself

    def is_due(self) -> bool:
        """Cheap: may anything be said now at all?"""
        with self._lock:
            self._tidy()
            wanted = (self._prefs or ReminderPrefs()).desktop
            return wanted and not self._pages and not self._notifier.problem()

    def step(self) -> int:
        """Say what is due and was not said; how many. Several at once are one notification."""
        if not self.is_due():
            return 0
        found = self._find()
        with self._lock:
            self._tidy()
            # what still counts is remembered longest: a renewal can be over for months
            current = {h.key for h in found}
            self._told = _last(self._told, current)
            self._hinted = _last(self._hinted, current)
            known = {*self._told, *self._hinted}
            fresh = [h for h in found if h.key not in known]
            if not fresh or self._pages:
                return 0
            new = [h.key for h in fresh]
            self._hinted = [*self._hinted, *new][-KEPT:]
        # without the lock: a desktop that hangs must not keep a page waiting
        shown = self._notifier.show(TITLE, fresh[0].text)
        with self._lock:
            if not shown:
                self._hinted = [k for k in self._hinted if k not in new]
                if not self._failed:
                    log.warning("a desktop notification could not be shown; it is tried again")
            else:
                self._save()
            self._failed = not shown
        return len(fresh) if shown else 0

    def _find(self) -> list[Hint]:
        prefs = self._prefs or ReminderPrefs()
        today = self._clock.today()
        out: list[Hint] = []
        if prefs.enabled:
            settings = self._settings()
            now = self._clock.now()
            local = now.astimezone(settings.tz)
            view = self._days.today_view(today)
            out = due_hints(
                prefs,
                now,
                today,
                local.hour * 60 + local.minute,
                settings.start_time.hour * 60 + settings.start_time.minute,
                [(m, view.series.get(m.series_key or "")) for m in view.meetings],
                [t for t in view.tasks if t.status != TaskStatus.DONE],
                [
                    *view.due_today_unscheduled,
                    *(t for t in view.due_elsewhere if t.due_date == today),
                ],
            )
        return [*out, *renewal_hints(prefs, self._renewals.all(), today)]

    # ------------------------------------------------------------------------------- kept

    def _tidy(self) -> None:
        now = self._tick()
        self._pages = {k: v for k, v in self._pages.items() if v[0] > now}

    def _load(self) -> None:
        try:
            raw = json.loads(self._path.read_text("utf-8"))
        except (OSError, ValueError):
            return
        if not isinstance(raw, dict):
            return
        self._told, self._hinted = _keys(raw.get("told")), _keys(raw.get("hinted"))
        kept = raw.get("prefs")
        if isinstance(kept, dict):
            self._prefs = _prefs(kept)

    def _save(self) -> None:
        """Never makes the data folder, which a restore may be moving: then it is written later."""
        text = json.dumps(
            {
                "told": self._told,
                "hinted": self._hinted,
                "prefs": asdict(self._prefs) if self._prefs else None,
            }
        )
        part = self._path.with_name(self._path.name + ".part")
        with contextlib.suppress(OSError):
            if self._path.parent.parent.is_dir():
                self._path.parent.mkdir(exist_ok=True)
            part.write_text(text, "utf-8")
            part.replace(self._path)


def _last(keys: list[str], current: set[str]) -> list[str]:
    return [*(k for k in keys if k not in current), *(k for k in keys if k in current)]


def _keys(value: object) -> list[str]:
    return [k for k in value if isinstance(k, str)][-KEPT:] if isinstance(value, list) else []


def _prefs(raw: dict[str, object]) -> ReminderPrefs:
    known = {f.name for f in fields(ReminderPrefs)} - {"meeting_lead"}
    lead = raw.get("meeting_lead")
    return ReminderPrefs(
        **{k: v for k, v in raw.items() if k in known and isinstance(v, bool)},
        meeting_lead=lead if isinstance(lead, int) and lead in LEADS else 5,
    )
