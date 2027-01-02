from datetime import date

import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.domain.renewals import months_on
from ppos.shared.errors import ConflictError, NotFoundError, ValidationError

TODAY = date(2026, 11, 24)


def test_the_month_day_survives_short_months() -> None:
    assert months_on(date(2027, 1, 31), 1, 31) == date(2027, 2, 28)
    assert months_on(date(2027, 1, 31), 2, 31) == date(2027, 3, 31)
    assert months_on(date(2028, 2, 29), 12, 29) == date(2029, 2, 28)
    assert months_on(date(2026, 12, 15), 1, 15) == date(2027, 1, 15)


def test_renewing_keeps_the_rhythm(container: Container) -> None:
    s = container.renewals
    early = s.add(name="Cloud", kind="subscription", due_on=date(2026, 12, 1), every_months=12)
    assert s.renew(early.id, date(2026, 12, 1)).due_on == date(2027, 12, 1)
    late = s.add(name="Music", kind="subscription", due_on=date(2026, 8, 31), every_months=1)
    r = s.renew(late.id, date(2026, 8, 31))
    assert r.due_on == date(2026, 11, 30) and r.month_day == 31 and r.renewed_on == TODAY
    s.update(late.id, {"note": "typo", "due_on": date(2026, 11, 30)})
    assert s.renew(late.id, date(2026, 11, 30)).due_on == date(2026, 12, 31)
    with pytest.raises(ConflictError):  # pressed twice
        s.renew(late.id, date(2026, 11, 30))


def test_a_password_counts_from_the_day_it_is_changed(container: Container) -> None:
    s = container.renewals
    p = s.add(name="Work account", kind="password", due_on=date(2026, 12, 20), every_months=3)
    assert s.renew(p.id, date(2026, 12, 20)).due_on == date(2027, 2, 24)
    back = s.put_back(p.id, date(2027, 2, 24), date(2026, 12, 20), 20, None)
    assert back.due_on == date(2026, 12, 20) and back.month_day == 20 and back.renewed_on is None
    with pytest.raises(ConflictError):
        s.put_back(p.id, date(2027, 2, 24), date(2026, 12, 20), 20, None)


def test_what_runs_out_once_needs_a_new_day(container: Container) -> None:
    s = container.renewals
    passport = s.add(name="Passport", kind="document", due_on=date(2027, 3, 31))
    with pytest.raises(ValidationError):
        s.renew(passport.id, date(2027, 3, 31))
    assert s.update(passport.id, {"due_on": date(2037, 3, 30)}).month_day == 30


def test_states_and_removing(container: Container) -> None:
    s = container.renewals
    a = s.add(name="A", kind="other", due_on=date(2026, 11, 23))
    b = s.add(name="B", kind="other", due_on=date(2026, 12, 8), remind_days=14)
    c = s.add(name="C", kind="other", due_on=date(2026, 12, 9), remind_days=14)
    assert [x.state(TODAY) for x in (a, b, c)] == ["over", "soon", "later"]
    s.remove(a.id)
    assert [x.name for x in s.all()] == ["B", "C"]
    for late in (
        lambda: s.update(a.id, {"name": "Z"}),
        lambda: s.renew(a.id, a.due_on),
        lambda: s.remove(a.id),
    ):
        with pytest.raises(NotFoundError):  # another window had it open
            late()
    s.restore(a.id)
    assert [x.name for x in s.all()] == ["A", "B", "C"]
    with pytest.raises(NotFoundError):
        s.remove("nope")
    with pytest.raises(ValidationError):
        s.add(name="  ", kind="other", due_on=TODAY)


def test_api(client: TestClient) -> None:
    bad = client.post("/api/renewals", json={"name": "x", "due_on": TODAY.isoformat(), "kind": "y"})
    assert bad.status_code == 422
    body = {"name": "Cloud", "due_on": "2026-11-30", "every_months": 1, "cost": "9.99 EUR"}
    rid = client.post("/api/renewals", json=body).json()["id"]
    [row] = client.get("/api/renewals").json()
    assert row["days_left"] == 6 and row["state"] == "soon" and row["cost"] == "9.99 EUR"
    assert client.patch(f"/api/renewals/{rid}", json={"cost": ""}).json()["cost"] == ""
    again = {"seen_due": "2026-11-30"}
    assert client.post(f"/api/renewals/{rid}/renew", json=again).json()["due_on"] == "2026-12-30"
    assert client.post(f"/api/renewals/{rid}/renew", json=again).status_code == 409
    assert client.delete(f"/api/renewals/{rid}").status_code == 204
    assert client.get("/api/renewals").json() == []
