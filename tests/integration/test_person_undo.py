"""B5-10: deleting a person can be undone: same person, talking points, meeting and series links."""

from datetime import datetime, timezone

from fastapi.testclient import TestClient

from ppos.bootstrap import Container


def test_deleting_a_person_can_be_undone(client: TestClient, container: Container) -> None:
    c = client
    now = datetime(2026, 11, 20, 10, tzinfo=timezone.utc)
    meeting = container.meetings.log_call("Sync", now, 30, people=["Priya"])
    pid = next(p.id for p in container.meetings.people() if p.name == "Priya")
    c.patch(f"/api/people-overview/{pid}", json={"role": "Staff", "talking_points": "promotion"})
    gone = c.delete(f"/api/people/{pid}")
    assert gone.status_code == 200
    assert c.get(f"/api/people-overview/{pid}").status_code == 404
    assert container.meetings.people() == []
    back = c.post(f"/api/people/undo-delete/{gone.json()['undo']}")
    assert back.status_code == 200 and back.json()["name"] == "Priya"
    detail = c.get(f"/api/people-overview/{pid}").json()
    assert detail["role"] == "Staff" and "promotion" in detail["talking_points"]
    ms, _ = container.meetings.between(now.date(), now.date())
    assert [p for m in ms if m.id == meeting.id for p in m.people_ids] == [pid]
    # a token works once, and an unknown person is a 404
    assert c.post(f"/api/people/undo-delete/{gone.json()['undo']}").status_code == 404
    assert c.delete("/api/people/nope").status_code == 404
