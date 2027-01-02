import subprocess
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.application.desktop_reminders import HOLDS_S, DesktopReminders
from ppos.bootstrap import Container
from ppos.domain.reminders import LOOK, ReminderPrefs
from ppos.infrastructure import desktop_notify
from ppos.shared.clock import FixedClock

ON = ReminderPrefs(enabled=True)
REAL_SHOW, REAL_PROBLEM = desktop_notify.NotifySend.show, desktop_notify.NotifySend.problem


class Desk:
    def __init__(self) -> None:
        self.shown: list[tuple[str, str]] = []
        self.wrong = ""
        self.takes = True

    def problem(self) -> str:
        return self.wrong

    def show(self, title: str, text: str) -> bool:
        if self.takes:
            self.shown.append((title, text))
        return self.takes


class Ticks:
    at = 1000.0

    def __call__(self) -> float:
        return self.at


@pytest.fixture
def desk() -> Desk:
    return Desk()


@pytest.fixture
def ticks() -> Ticks:
    return Ticks()


def made(c: Container, clock: FixedClock, desk: Desk, ticks: Ticks) -> DesktopReminders:
    path = c.settings.local_data_dir / "cache" / "reminders.json"
    return DesktopReminders(c.days, c.renewals, c.settings_service.get, clock, path, desk, ticks)


def test_says_it_once_without_names_when_no_page_can(
    container: Container, clock: FixedClock, desk: Desk, ticks: Ticks
) -> None:
    container.renewals.add(name="Secret bank", kind="password", due_on=clock.today())
    r = made(container, clock, desk, ticks)
    assert r.step() == 0  # the page is just being opened
    r.here("a", "yes")
    ticks.at += HOLDS_S - 1
    assert r.step() == 0  # a page can say it itself
    ticks.at += 2
    assert r.step() == 1
    assert desk.shown == [("Personal OS", LOOK)]
    assert r.step() == 0
    again = made(container, clock, desk, ticks)  # after a restart
    ticks.at += HOLDS_S + 1
    assert again.step() == 0 and len(desk.shown) == 1
    kept = (container.settings.local_data_dir / "cache" / "reminders.json").read_text()
    assert "Secret" not in kept


def test_pages(container: Container, clock: FixedClock, desk: Desk, ticks: Ticks) -> None:
    container.renewals.add(name="A", kind="other", due_on=clock.today())
    r = made(container, clock, desk, ticks)
    assert r.here("a", "quiet").desktop is False  # somebody is presenting
    other = r.here("b", "no")
    assert other.desktop is False and other.quiet
    assert r.step() == 0
    r.here("a", "gone")
    assert r.here("b", "no").desktop is True
    [key] = [f"{x.id}:{x.due_on}:0" for x in container.renewals.all()]
    r.told([key])  # the page was faster
    assert r.step() == 0
    assert r.here("b", "no").told == [key]


def test_a_desktop_that_refuses_is_tried_again(
    container: Container, clock: FixedClock, desk: Desk, ticks: Ticks
) -> None:
    container.renewals.add(name="A", kind="other", due_on=clock.today())
    r = made(container, clock, desk, ticks)
    r.here("a", "gone")
    desk.takes = False
    assert r.step() == 0
    desk.takes = True
    assert r.step() == 1
    r.set_prefs(ReminderPrefs(desktop=False))
    container.renewals.add(name="B", kind="other", due_on=clock.today())
    assert r.step() == 0 and r.here("a", "no").desktop is False
    desk.wrong = "no notify-send"
    r.set_prefs(ReminderPrefs())
    assert r.step() == 0 and r.here("a", "no").problem == "no notify-send"


def test_a_meeting_has_the_key_of_the_page(
    container: Container, client: TestClient, clock: FixedClock, desk: Desk, ticks: Ticks
) -> None:
    start = clock.now() + timedelta(minutes=4)
    body = {"title": "Talk about pay", "start_at": start.isoformat(), "minutes": 15}
    meeting = client.post("/api/meetings", json=body).json()
    r = made(container, clock, desk, ticks)
    r.here("a", "gone")
    assert r.step() == 0  # reminders are off until they are switched on
    r.set_prefs(ON)
    assert r.step() >= 1
    assert desk.shown == [("Personal OS", "Something starts in 4 min. Open the app to see it.")]
    hinted = r.here("a", "no").hinted
    assert f"meeting:{meeting['id']}:{meeting['start_at']}" in hinted
    clock.advance(minutes=30)
    container.renewals.add(name="A", kind="other", due_on=date(2030, 1, 1))
    assert r.step() == 0  # nothing old is announced


def test_what_still_counts_is_not_forgotten(
    container: Container, clock: FixedClock, desk: Desk, ticks: Ticks
) -> None:
    container.renewals.add(name="Over", kind="other", due_on=clock.today() - timedelta(days=3))
    r = made(container, clock, desk, ticks)
    r.here("a", "gone")
    assert r.step() == 1
    for n in range(4):
        r.told(f"meeting:{n}:{i}" for i in range(200))
        assert r.step() == 0
    assert len(desk.shown) == 1


def test_damaged_file(
    container: Container, clock: FixedClock, desk: Desk, ticks: Ticks, tmp_path: Path
) -> None:
    path = container.settings.local_data_dir / "cache" / "reminders.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    for text in ("{", "[]", '{"told": 3, "prefs": {"meeting_lead": "x", "enabled": 1}}'):
        path.write_text(text)
        assert made(container, clock, desk, ticks).here("a", "no").told == []


def test_api(client: TestClient) -> None:
    one = client.get("/api/reminders/here?page=a&can=yes").json()
    assert one["prefs"] is None and one["desktop"] is False and one["problem"]
    prefs = {"enabled": True, "meetings": True, "meeting_lead": 10, "timeboxes": False}
    prefs |= {"due_today": True, "renewals": True, "desktop": True}
    assert client.put("/api/reminders/prefs", json=prefs).status_code == 204
    assert client.post("/api/reminders/told", json={"keys": ["x"]}).status_code == 204
    two = client.get("/api/reminders/here?page=a&can=yes").json()
    assert two["prefs"] == prefs and two["told"] == ["x"]
    quiet = client.get("/api/reminders/quiet?page=s")
    assert quiet.status_code == 204 and not quiet.content
    assert client.get("/api/reminders/here?page=a&can=no").json()["quiet"] is True
    assert client.get("/api/reminders/quiet?page=s&gone=true").status_code == 204
    assert client.get("/api/reminders/here?page=a&can=no").json()["quiet"] is False
    assert client.get("/api/reminders/here?page=a&can=maybe").status_code == 422
    assert client.post("/api/reminders/test").json()["problem"]


def test_notify_send_gets_plain_text(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[list[str]] = []

    def run(cmd: list[str], **_: object) -> subprocess.CompletedProcess[bytes]:
        calls.append(cmd)
        return subprocess.CompletedProcess(cmd, 0)

    monkeypatch.setattr(desktop_notify.subprocess, "run", run)
    assert REAL_SHOW(desktop_notify.NotifySend(), "-t", "<b> & more")
    assert calls[0][-3:] == ["--", "-t", "&lt;b&gt; &amp; more"]
    monkeypatch.setattr(desktop_notify.sys, "platform", "linux")
    monkeypatch.setattr(desktop_notify.shutil, "which", lambda _: None)
    assert "libnotify-bin" in REAL_PROBLEM(desktop_notify.NotifySend())


def test_far_from_now_is_utc() -> None:
    from ppos.domain.reminders import stamp

    at = datetime(2027, 1, 2, 9, 0, tzinfo=timezone(timedelta(hours=1)))
    assert stamp(at) == "2027-01-02T08:00:00Z"
