"""B7-1: a save based on older text is refused (409) instead of overwriting another tab's text."""

from fastapi.testclient import TestClient


def _person(client: TestClient) -> str:
    return str(client.post("/api/people-overview", json={"name": "Marcus Lee"}).json()["id"])


def test_talking_points_with_a_stale_base_are_refused_and_nothing_is_overwritten(
    client: TestClient,
) -> None:
    pid = _person(client)
    url = f"/api/people-overview/{pid}"
    assert (
        client.patch(url, json={"talking_points": "A", "base_talking_points": ""}).status_code
        == 204
    )
    # the second tab still thinks the text is ""
    r = client.patch(url, json={"talking_points": " +B", "base_talking_points": ""})
    assert r.status_code == 409 and "elsewhere" in r.json()["detail"]
    assert client.get(url).json()["talking_points"] == "A"
    # based on what the server has: accepted
    assert (
        client.patch(
            url, json={"talking_points": "A and B", "base_talking_points": "A"}
        ).status_code
        == 204
    )
    # without a base (the role box, older callers) nothing changes
    assert client.patch(url, json={"role": "Staff"}).status_code == 204
    assert client.get(url).json()["talking_points"] == "A and B"


def test_review_sections_with_a_stale_base_are_refused(client: TestClient) -> None:
    r = client.post("/api/reviews", json={"kind": "month", "period": "2026-11"})
    assert r.status_code in (200, 201), r.text
    rid = r.json()["id"]
    url = f"/api/reviews/{rid}"
    ok = client.patch(url, json={"highlights": "first", "base": {"highlights": ""}})
    assert ok.status_code == 200 and ok.json()["highlights"] == "first"
    stale = client.patch(url, json={"highlights": "second tab", "base": {"highlights": ""}})
    assert stale.status_code == 409
    assert client.get(url).json()["highlights"] == "first"
    # another section is independent
    ok2 = client.patch(url, json={"challenges": "c", "base": {"challenges": ""}})
    assert ok2.status_code == 200
    assert (
        client.patch(url, json={"highlights": "third", "base": {"highlights": "first"}}).status_code
        == 200
    )
