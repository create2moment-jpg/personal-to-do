from fastapi.testclient import TestClient


def test_tag_browser_and_stars(client: TestClient) -> None:
    def make(title: str, tags: list[str]) -> str:
        r = client.post("/api/notes", json={"title": title, "tags": tags})
        assert r.status_code == 201
        return str(r.json()["id"])

    a = make("Alpha", ["work", "q1_plan"])
    b = make("Beta", ["work/1on1", "work"])
    make("Gamma", ["home"])
    make("Delta", ["q1xplan"])  # must not match "q1_plan" via LIKE wildcards

    tags = {t["tag"]: t["count"] for t in client.get("/api/notes/tags").json()}
    assert tags == {"work": 2, "work/1on1": 1, "q1_plan": 1, "home": 1, "q1xplan": 1}

    # a parent tag finds its children; "#Work" is normalised
    titles = {n["title"] for n in client.get("/api/notes", params={"tag": "#Work"}).json()}
    assert titles == {"Alpha", "Beta"}
    titles = {n["title"] for n in client.get("/api/notes", params={"tag": "q1_plan"}).json()}
    assert titles == {"Alpha"}

    # starring keeps the version, floats the note to the top, and can be undone
    v = client.get(f"/api/notes/{a}").json()["version"]
    r = client.put(f"/api/notes/{a}/star")
    assert r.json()["starred"] is True and r.json()["version"] == v
    listed = client.get("/api/notes").json()
    assert listed[0]["id"] == a and listed[0]["starred"] is True
    assert [n["id"] for n in client.get("/api/notes", params={"starred": True}).json()] == [a]
    client.delete(f"/api/notes/{a}/star")
    assert client.get("/api/notes", params={"starred": True}).json() == []
    assert client.put("/api/notes/nope/star").status_code == 404
    assert b
