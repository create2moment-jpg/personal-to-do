"""The vault's API: each binding rule of docs/specs/vault.md, section 7. Entries are made up."""

from __future__ import annotations

import inspect
import json
import logging
import re
import sqlite3
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure.backup import create_backup, export_json
from ppos.infrastructure.config import Settings
from ppos.infrastructure.pairing import new_pairing_code
from ppos.shared.clock import FixedClock
from ppos_api.main import create_app
from tests.integration.test_read_unit_of_work import holding_write_lock
from tests.vaultkit import MARK, OTHER, PASS, WAY_BACK, QuickCipher, Time

BASE = "/api/secrets-vault"
ORIGIN = "http://127.0.0.1:8765"
POSTS: dict[str, dict[str, Any]] = {
    "/create": {"passphrase": PASS},
    "/unlock": {"passphrase": PASS},
    "/lock": {},
    "/passphrase": {"current": PASS, "new": OTHER},
    "/idle": {"minutes": 10},
    "/entries/create": {"id": "e1", "kind": "login", "title": "Shop"},
    "/entries/read": {"id": "e1"},
    "/entries/reveal": {"id": "e1", "what": "secret"},
    "/entries/update": {"id": "e1", "base_revision": 1, "title": "New"},
    "/entries/delete": {"id": "e1", "base_revision": 1},
    "/entries/restore": {"id": "e1"},
    "/entries/delete-forever": {"id": "e1", "base_revision": 1},
    "/generate": {},
    "/check-sheet": {"passphrase": PASS},
    "/sync/test": {"address": "/nowhere/vault.git"},
    "/sync/connect": {"address": "/nowhere/vault.git", "understood": True},
    "/sync/start-from": {"address": "/nowhere/v.git", "passphrase": PASS, "understood": True},
    "/sync/now": {},
    "/sync/seen": {},
    "/sync/pause": {"paused": True},
    "/sync/disconnect": {},
    "/sync/open-theirs": {"passphrase": PASS},
    "/recovery/begin": {"passphrase": PASS, **WAY_BACK},
    "/recovery/confirm": {"code": "x"},
    "/recovery/off": {"passphrase": PASS},
    "/recovery/reset": {"code": "x", "answers": ["a", "b", "c"], "new_passphrase": OTHER},
}
GETS = (
    "/status", "/entries", "/entries/deleted", "/versions", "/recovery", "/recovery/questions",
)  # fmt: skip
FREE = (
    "/status",
    "/create",
    "/unlock",
    "/recovery/questions",
    "/recovery/reset",
    "/sync/start-from",
)


class Page:
    """A paired browser window: sends what the app's page sends."""

    def __init__(self, app: Any, *, pair: bool = True, base_url: str = ORIGIN) -> None:
        self.http = TestClient(
            app, base_url=base_url, client=("127.0.0.1", 50000), raise_server_exceptions=False
        )
        self.http.headers["Origin"] = base_url
        self.http.headers["Content-Type"] = "application/json"
        self.seen: list[Any] = []
        if pair:
            code = new_pairing_code(app.state.container.settings)
            r = self.http.get(f"/?pair={code}", follow_redirects=False)
            self.http.headers["X-PPOS-Bind"] = r.headers["location"].split("#ppos-bind=")[1]

    def get(self, path: str, **kw: Any) -> Any:
        return self._keep(self.http.get(BASE + path, **kw))

    def post(self, path: str, body: dict[str, Any] | None = None, **kw: Any) -> Any:
        return self._keep(self.http.post(BASE + path, content=json.dumps(body or {}), **kw))

    def _keep(self, r: Any) -> Any:
        self.seen.append(r)
        return r

    def open(self, how: str = "/unlock", passphrase: str = PASS) -> Any:
        r = self.post(how, {"passphrase": passphrase})
        if r.is_success and r.json()["session"]:
            self.http.headers["X-PPOS-Vault"] = r.json()["session"]
        return r


def make_app(tmp_path: Path, clock: FixedClock, **kw: Any) -> Any:
    dist = tmp_path / "web"
    (dist / "assets").mkdir(parents=True, exist_ok=True)
    (dist / "index.html").write_text("<!doctype html><title>t</title>", encoding="utf-8")
    app = create_app(Settings(local_data_dir=tmp_path / "data", web_dist_dir=dist, **kw), clock)
    vault = app.state.container.secrets_vault
    vault._cipher = QuickCipher()  # the real one takes seconds for each call
    vault._now, vault._asleep = Time(), Time()
    return app


@pytest.fixture
def app(tmp_path: Path, clock: FixedClock) -> Any:
    return make_app(tmp_path, clock)


@pytest.fixture
def page(app: Any) -> Iterator[Page]:
    p = Page(app)
    assert p.open("/create").status_code == 201
    yield p
    for r in p.seen:  # every answer of every test
        assert r.headers["cache-control"] == "no-store", r.request.url


def every_call(p: Page, **kw: Any) -> Iterator[tuple[str, Any]]:
    for path in GETS:
        yield path, p.get(path, **kw)
    for path, body in POSTS.items():
        yield path, p.post(path, body, **kw)


def routes() -> list[Any]:
    from ppos_api.routes.secrets_vault import router

    return list(router.routes)


def add(p: Page, entry_id: str = "e1", **values: Any) -> Any:
    return p.post("/entries/create", {"id": entry_id, "kind": "login", "title": "Shop", **values})


# ---------------------------------------------------------------- who may call at all
def test_the_table_above_lists_every_route(app: Any) -> None:
    paths = {p.removeprefix(BASE) for p in app.openapi()["paths"] if p.startswith(BASE)}
    assert paths == {*GETS, *POSTS}
    for r in routes():
        assert "{" not in r.path and not r.dependant.query_params  # nothing in a URL


def test_the_api_token_is_refused_everywhere(app: Any, page: Page) -> None:
    bearer = {"Authorization": f"Bearer {app.state.api_token}"}
    for path, r in every_call(page, headers=bearer):
        assert r.status_code == 403, path
    script = Page(app, pair=False)
    for path, r in every_call(script, headers=bearer):
        assert r.status_code == 403, path
    assert script.http.get("/api/tasks", headers=bearer).status_code == 200
    assert script.get("/status").status_code == 401


@pytest.mark.parametrize(
    "weak",
    [
        {"auth": False},
        {"require_pairing": False},
        {"host": "0.0.0.0"},
        {"host": "192.168.1.20"},
        {"dev": True},
        {"cors_origins": ["http://127.0.0.1:9999"]},
    ],
    ids=lambda w: next(iter(w)),
)
def test_weakened_settings_switch_the_vault_off(
    tmp_path: Path, clock: FixedClock, weak: dict[str, Any]
) -> None:
    app = make_app(tmp_path, clock, **weak)
    needs_pair = weak.get("auth", True) and weak.get("require_pairing", True)
    p = Page(app, pair=needs_pair)
    p.http.get("/")  # without pairing the page gets its cookie here
    assert p.http.get("/api/tasks").status_code == 200
    for path, r in every_call(p):
        assert r.status_code == 403, path
        assert r.headers["cache-control"] == "no-store"
    assert not (tmp_path / "data" / "vault" / "vault.age").exists()


def test_a_proxy_another_host_name_or_a_remote_peer_is_refused(
    tmp_path: Path, clock: FixedClock
) -> None:
    app = make_app(tmp_path, clock, allowed_hosts=["box.example"])
    p = Page(app)
    for name in ("X-Forwarded-For", "X-Forwarded-Host", "Forwarded", "Via"):
        assert p.get("/status", headers={name: "x"}).status_code == 403
    assert Page(app, base_url="http://box.example:8765").get("/status").status_code == 403
    far = TestClient(app, base_url=ORIGIN, client=("10.0.0.9", 1), headers=dict(p.http.headers))
    far.cookies = p.http.cookies
    assert far.get(f"{BASE}/status").status_code == 403
    assert p.get("/status").status_code == 200


def test_a_change_needs_the_origin_of_this_page(page: Page) -> None:
    for origin in ("http://127.0.0.1:9999", "http://localhost:8765", "null", "https://a.example"):
        for path, body in POSTS.items():
            assert page.post(path, body, headers={"Origin": origin}).status_code == 403
    del page.http.headers["Origin"]
    for path, body in POSTS.items():
        assert page.post(path, body).status_code == 403, path
    assert page.get("/entries").status_code == 200  # a browser sends none with a plain read
    assert page.get("/entries", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403


def test_a_signed_url_does_not_open_the_vault(app: Any, page: Page) -> None:
    url = page.http.post("/api/pair/sign", json={"paths": [f"{BASE}/entries"]}).json()["urls"][0]
    session = page.http.headers["X-PPOS-Vault"]
    plain = TestClient(app, base_url=ORIGIN, client=("127.0.0.1", 1))
    plain.cookies = page.http.cookies
    assert plain.get(url, headers={"X-PPOS-Vault": session}).status_code == 403


# ------------------------------------------------------------------- vault session
def test_all_but_a_few_calls_need_the_session_of_this_window(app: Any, page: Page) -> None:
    session = page.http.headers["X-PPOS-Vault"]
    assert len(session) >= 32
    second = Page(app)  # another paired window
    for wrong in (None, "", "x", session[:-1], session + "x", "ä".encode()):
        headers = {} if wrong is None else {"X-PPOS-Vault": wrong}
        for path, r in every_call(second, headers=headers):
            if path == "/lock":  # open to every paired page, see test_n5
                assert page.open().status_code == 200
            elif path not in FREE:
                assert r.status_code == 423, path
            second.http.headers.pop("X-PPOS-Vault", None)
    other = second.open().json()["session"]
    assert other != session
    assert second.get("/entries").status_code == page.get("/entries").status_code == 200


def test_the_session_ends_with_lock_idle_sleep_and_restart(
    app: Any, page: Page, tmp_path: Path, clock: FixedClock
) -> None:
    vault = app.state.container.secrets_vault
    second = Page(app)
    second.open()
    assert second.post("/lock").status_code == 200
    assert page.get("/entries").status_code == 423  # one window locks all
    page.open()
    assert second.get("/entries").status_code == 423  # the old session does not come back
    vault._now.t += 301
    assert page.get("/entries").status_code == 423
    page.open()
    vault._asleep.t += 60
    assert page.get("/entries").status_code == 423
    page.open()
    again = Page(make_app(tmp_path, clock))
    again.http.headers["X-PPOS-Vault"] = page.http.headers["X-PPOS-Vault"]
    assert again.get("/entries").status_code == 423


def test_sessions_are_random_kept_as_hashes_and_compared_in_constant_time(
    app: Any, page: Page, monkeypatch: pytest.MonkeyPatch
) -> None:
    from ppos.application import secrets_vault as service

    session = page.http.headers["X-PPOS-Vault"]
    vault = app.state.container.secrets_vault
    assert session not in repr(vault._session) + repr(vars(vault._session))
    second = Page(app)
    asked: list[int] = []
    monkeypatch.setattr(service.secrets, "token_urlsafe", lambda n: asked.append(n) or "t" * 43)
    compared: list[int] = []
    real = service.hmac.compare_digest

    def compare(a: bytes, b: bytes) -> bool:
        compared.append(1)
        return real(a, b)

    monkeypatch.setattr(service.hmac, "compare_digest", compare)
    second.open()
    assert asked == [32]  # 256 bits
    compared.clear()
    assert page.get("/entries").status_code == 200
    assert len(compared) >= 2  # all of them, also after the match


def test_status_does_not_extend_the_idle_time_and_says_little_without_a_session(
    app: Any, page: Page
) -> None:
    now = app.state.container.secrets_vault._now
    for _ in range(5):
        now.t += 50
        assert page.get("/status").json()["state"] == "unlocked"
    st = page.get("/status").json()
    assert st["seconds_left"] == 50 and st["idle_minutes"] == 5 and st["this_window"] is True
    other = Page(app).get("/status").json()
    assert other["state"] == "unlocked" and other["this_window"] is False
    assert other["seconds_left"] is other["idle_minutes"] is other["revision"] is None
    now.t += 51
    assert page.get("/status").json()["state"] == "locked"


# ----------------------------------------------------------------- what is sent
def test_lists_and_entries_hold_no_secret_and_reveal_gives_one(page: Page) -> None:
    fields = [
        {"id": "f1", "name": "PIN", "value": "HIDDEN-1", "hidden": True},
        {"id": "f2", "name": "Shelf", "value": "shown", "hidden": False},
    ]
    values = {"username": "sam", "url": "https://shop.example", "fields": fields}
    answers = [add(page, secret="SECRET-1", notes="NOTE-1", **values)]
    change = {"id": "e1", "base_revision": 1, "secret": "SECRET-2", "notes": "NOTE-2"}
    change["fields"] = [{"id": "f1", "name": "PIN", "value": "HIDDEN-2"}, fields[1]]
    answers += [
        page.post("/entries/update", change),
        page.get("/entries"),
        page.post("/entries/read", {"id": "e1"}),
        page.post("/entries/delete", {"id": "e1", "base_revision": 2}),
        page.get("/entries/deleted"),
        page.post("/entries/restore", {"id": "e1"}),
        page.get("/versions"),
        page.get("/status"),
    ]
    for r in answers:
        assert r.is_success and not re.search("SECRET-|NOTE-|HIDDEN-", r.text), r.request.url
    entry = page.post("/entries/read", {"id": "e1"}).json()
    assert entry["has_secret"] and entry["has_notes"] and entry["username"] == "sam"
    assert [f["value"] for f in entry["fields"]] == [None, "shown"]
    assert [o["revision"] for o in entry["old"]] == [1]
    replaced = entry["old"][0]["replaced"]  # what was replaced, not its value
    assert {"what": "secret", "name": ""} in replaced
    assert {"what": "field:f1", "name": "PIN"} in replaced
    assert "username" not in [x["what"] for x in replaced]

    def reveal(what: str, revision: int | None = None) -> Any:
        body = {"id": "e1", "what": what, "revision": revision}
        return page.post("/entries/reveal", body).json()

    assert reveal("secret") == {"value": "SECRET-2"}
    assert reveal("notes", 1) == {"value": "NOTE-1"}
    assert reveal("field:f1", 1) == {"value": "HIDDEN-1"}
    assert reveal("username", 1) == {"value": "sam"}


def test_a_refused_request_never_repeats_what_was_sent(page: Page) -> None:
    add(page, secret=MARK)
    long = MARK * 20_000
    bad: list[tuple[str, Any]] = [
        ("/unlock", {"passphrase": [MARK]}),
        ("/unlock", {"passphrase": MARK * 200}),
        ("/unlock", {"passphrase": PASS, MARK: MARK}),
        ("/unlock", {"passphrase": MARK}),
        ("/unlock", {"passphrase": PASS, "version": MARK}),
        ("/passphrase", {"current": MARK, "new": MARK}),
        ("/idle", {"minutes": MARK}),
        ("/entries/create", {"id": MARK + "!", "kind": "login", "title": MARK}),
        ("/entries/create", {"id": "e2", "kind": MARK, "title": MARK}),
        ("/entries/create", {"id": "e2", "kind": "login", "title": "T", "secret": long}),
        ("/entries/create", {"id": "e2", "kind": "login", "title": "T", "secret": MARK + "\ud800"}),
        ("/entries/create", {"id": "e1", "kind": "login", "title": MARK}),
        ("/entries/create", {"id": "e2", "kind": "login", "title": "T", "fields": [{MARK: MARK}]}),
        ("/entries/read", {"id": MARK}),
        ("/entries/update", {"id": "e1", "base_revision": 9, "secret": MARK}),
        ("/entries/reveal", {"id": "e1", "what": MARK}),
        ("/generate", {"kind": MARK}),
    ]
    for path, body in bad:
        r = page.post(path, body)
        assert 400 <= r.status_code < 500, (path, r.status_code)
        assert MARK not in r.text + str(dict(r.headers)), path
    raws = (b'{"passphrase": "' + MARK.encode(), MARK.encode(), b"[" * 100_000, b"\xff" + b"{}")
    for raw in raws:
        r = page.http.post(BASE + "/unlock", content=raw)
        assert r.status_code in (400, 422) and MARK not in r.text


def test_an_unexpected_error_says_and_logs_nothing(
    app: Any, page: Page, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)

    def broken(*_: object, **__: object) -> None:
        raise RuntimeError(MARK)

    monkeypatch.setattr(app.state.container.secrets_vault, "entry", broken)
    r = page.post("/entries/read", {"id": "e1"})
    assert r.status_code == 500 and MARK not in r.text + caplog.text
    assert not any(x.exc_info for x in caplog.records if x.name.startswith("ppos"))


# --------------------------------------------------------------- limits and overlap
def test_sizes_are_limited(page: Page) -> None:
    assert page.post("/unlock", {"passphrase": "x" * 1024}).status_code == 422  # wrong, but tried
    assert page.post("/unlock", {"passphrase": "x" * 1025}).json()["error"] == "InvalidRequest"
    big = b'{"passphrase": "' + b"x" * (16 * 1024 * 1024) + b'"}'
    assert page._keep(page.http.post(BASE + "/unlock", content=big)).status_code == 413
    pieces = (b"x" * 1024 * 1024 for _ in range(18))  # no Content-Length
    assert page._keep(page.http.post(BASE + "/unlock", content=pieces)).status_code == 413


def test_slow_calls_run_beside_the_app_and_a_second_one_gets_429(app: Any, page: Page) -> None:
    cipher = app.state.container.secrets_vault._cipher
    add(page)
    cipher.gate = threading.Event()
    cipher.entered.clear()
    done: list[Any] = []
    saving = threading.Thread(target=lambda: done.append(add(page, "e2")))
    saving.start()
    assert cipher.entered.wait(5)
    try:
        assert page.get("/entries").status_code == 200  # the app goes on
        assert page.http.get("/api/tasks").status_code == 200
        for path in ("/unlock", "/passphrase", "/entries/update", "/entries/delete", "/idle"):
            r = page.post(path, POSTS[path])
            assert (r.status_code, r.json()["error"]) == (429, "VaultBusyError"), path
            assert r.headers["retry-after"] == "1"
    finally:
        cipher.gate.set()
        saving.join()
    assert done[0].status_code == 201
    assert add(page, "e3").status_code == 201


def test_no_vault_route_runs_on_the_event_loop() -> None:
    assert len(routes()) == len(GETS) + len(POSTS)
    for r in routes():
        assert not inspect.iscoroutinefunction(r.endpoint), r.path


def test_too_many_wrong_attempts_is_told_apart_from_busy(page: Page) -> None:
    codes = [page.post("/unlock", {"passphrase": "wrong one"}).status_code for _ in range(6)]
    assert codes == [422] * 5 + [429]
    assert page.open().json()["error"] == "TooManyAttemptsError"


# ------------------------------------------------------------- conflicts and repeats
def test_conflicts_name_the_revision_and_repeats_change_nothing(app: Any, page: Page) -> None:
    first = add(page, secret="a")
    again = add(page, secret="a")
    assert first.status_code == again.status_code == 201 and first.json() == again.json()
    change = {"id": "e1", "base_revision": 1, "secret": "b"}
    assert page.post("/entries/update", change).json()["revision"] == 2
    before = page.get("/status").json()["revision"]
    assert page.post("/entries/update", change).json()["revision"] == 2
    assert page.get("/status").json()["revision"] == before
    for path, body in (
        ("/entries/update", {**change, "secret": "from another window"}),
        ("/entries/delete", {"id": "e1", "base_revision": 1}),
        ("/entries/create", {"id": "e1", "kind": "login", "title": "Other"}),
    ):
        r = page.post(path, body)
        assert (r.status_code, r.json()["revision"]) == (409, 2), path


def test_a_missing_file_with_versions_is_said_and_can_be_opened(app: Any, page: Page) -> None:
    add(page, secret="kept")
    assert page.get("/status").json()["versions"] == []  # nothing wrong: not listed
    file = app.state.container.settings.local_data_dir / "vault" / "vault.age"
    file.unlink()
    page.post("/lock")
    st = page.get("/status").json()
    assert st["state"] == "versions_only" and len(st["versions"]) == 2
    assert page.open("/create").status_code == 409
    assert page.post("/create", {"suggest": True}).status_code == 409
    name = st["versions"][0]["name"]
    wrong = page.post("/unlock", {"passphrase": OTHER, "version": name})
    assert wrong.status_code == 422 and not file.exists()
    r = page.post("/unlock", {"passphrase": PASS, "version": name})
    assert r.status_code == 200 and file.exists()
    page.http.headers["X-PPOS-Vault"] = r.json()["session"]
    assert page.post("/entries/reveal", POSTS["/entries/reveal"]).json() == {"value": "kept"}


def test_an_old_version_cannot_be_put_back_with_an_old_passphrase_alone(
    app: Any, page: Page
) -> None:
    add(page)
    page.post("/passphrase", {"current": PASS, "new": OTHER})
    page.open(passphrase=OTHER)
    oldest = page.get("/versions").json()["versions"][-1]["name"]
    file = app.state.container.settings.local_data_dir / "vault" / "vault.age"
    before = file.read_bytes()
    stranger = Page(app)
    body = {"passphrase": PASS, "version": oldest}
    assert stranger.post("/unlock", body).status_code == 423
    page.post("/lock")
    assert page.post("/unlock", body).status_code == 423
    assert file.read_bytes() == before
    page.open(passphrase=OTHER)
    assert page.post("/unlock", body).status_code == 200  # from an open window it is a choice
    assert file.read_bytes() != before


def test_a_new_passphrase_ends_the_other_windows(app: Any, page: Page) -> None:
    second = Page(app)
    second.open()
    r = page.post("/passphrase", {"current": PASS, "new": OTHER})
    assert r.status_code == 200 and r.json()["changed"] is True
    page.http.headers["X-PPOS-Vault"] = r.json()["session"]
    assert page.get("/entries").status_code == 200
    assert second.get("/entries").status_code == 423


def test_words_are_offered_before_the_first_vault_and_generated_later(
    tmp_path: Path, clock: FixedClock
) -> None:
    p = Page(make_app(tmp_path, clock))
    assert p.post("/generate").status_code == 423
    r = p.post("/create", {"suggest": True})
    assert r.status_code == 200 and len(r.json()["suggested"].split("-")) == 6
    assert p.get("/status").json()["state"] == "none"
    assert p.post("/create", {}).status_code == 422
    assert p.open("/create", r.json()["suggested"]).status_code == 201
    body = {"kind": "password", "length": 24, "groups": ["lower", "digits"]}
    got = p.post("/generate", body).json()
    assert re.fullmatch("[a-z0-9]{24}", got["value"]) and got["bits"] > 100


# ---------------------------------------------------------------- nothing left behind
def test_after_a_full_session_nothing_is_found_anywhere(
    app: Any, page: Page, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    phrase = f"{MARK} phrase nobody writes"
    page.post("/passphrase", {"current": PASS, "new": phrase})
    page.open(passphrase=phrase)
    field = {"id": MARK, "name": MARK, "value": MARK}
    everything = {k: MARK for k in ("title", "username", "secret", "url", "notes")}
    assert add(page, MARK, **{**everything, "fields": [field]}).status_code == 201
    page.post("/entries/update", {"id": MARK, "base_revision": 1, "secret": MARK + "2"})
    page.post("/entries/update", {"id": MARK, "base_revision": 1, "secret": MARK + "3"})
    page.post("/entries/reveal", {"id": MARK, "what": "secret"})
    page.post("/entries/reveal", {"id": MARK, "what": f"field:{MARK}", "revision": 1})
    page.post("/unlock", {"passphrase": MARK})
    page.post("/entries/delete", {"id": MARK, "base_revision": 2})
    page.post("/entries/delete-forever", {"id": MARK, "base_revision": 3})
    page.post("/lock")
    assert page.open(passphrase=phrase).status_code == 200

    settings = app.state.container.settings
    export_json(settings)
    create_backup(settings)
    for url in ("/api/search?q=MARKER", "/api/assistant/search?q=MARKER"):
        r = page.http.get(url)
        assert r.status_code != 200 or "51d9" not in r.text
    conn = sqlite3.connect(settings.db_path)
    dump = "\n".join(conn.iterdump())
    rows = conn.execute(
        "SELECT entity_id, action, details FROM audit_log WHERE entity_type = 'secrets_vault'"
    ).fetchall()
    conn.close()
    assert "phrase nobody writes" not in dump and MARK not in dump
    assert {(e, d) for e, _, d in rows} == {("", "{}")}
    actions = [a for _, a, _ in rows]
    assert set(actions) == {"unlocked", "locked", "changed"}
    # create, passphrase, add, one update (the second was refused), delete, delete for good
    assert actions.count("changed") == 6 and actions.count("locked") == 1
    for path in settings.local_data_dir.rglob("*"):
        if path.is_file():
            assert MARK.encode() not in path.read_bytes(), path
    for record in caplog.records:
        ours = record.name.split(".")[0] not in ("httpx", "httpcore")
        if ours:  # those two are the test's own client
            assert MARK not in str(record.__dict__) + record.getMessage()


def test_the_audit_log_also_says_that_the_time_was_up(app: Any, page: Page) -> None:
    app.state.container.secrets_vault._now.t += 301
    conn = sqlite3.connect(app.state.container.settings.db_path)
    query = "SELECT action FROM audit_log WHERE entity_type = 'secrets_vault' ORDER BY rowid"
    for _ in range(100):  # the timer writes it, a moment after somebody asks
        page.get("/status")
        found = [a for (a,) in conn.execute(query)]
        if "locked" in found:
            break
        threading.Event().wait(0.1)
    conn.close()
    assert found == ["changed", "locked"]


def test_the_timer_does_not_touch_the_database_during_a_restore(tmp_path: Path) -> None:
    from ppos_api.maintenance import Maintenance

    done = threading.Event()
    maintenance = Maintenance(tmp_path)
    with maintenance.exclusive():
        timer = threading.Thread(target=maintenance.write_later, args=(done.set,))
        timer.start()
        assert not done.wait(0.3)
    timer.join(5)
    assert done.is_set()


def test_reading_does_not_wait_for_the_database(app: Any, page: Page) -> None:
    with holding_write_lock(app.state.container.settings.db_path):
        start = time.monotonic()
        assert [page.get(path).status_code for path in GETS] == [200] * len(GETS)
        assert time.monotonic() - start < 3


def test_only_the_api_and_the_wiring_know_the_vault() -> None:
    root = Path(__file__).parents[2]
    files = [*root.glob("packages/**/*.py"), *root.glob("apps/api/**/*.py")]
    users = {p.name for p in files if "secrets_vault" in p.read_text(encoding="utf-8")}
    assert users == {
        "secrets_vault.py",  # domain, application, route
        "age_cipher.py",
        "vault_store.py",
        "vault_recovery.py",  # the way back in: domain, application
        "bootstrap.py",
        "main.py",
        "cli.py",  # `ppos vault set-aside`, and the masked access log
        "workspace.py",  # its timer waits for a running restore
        "vault_sync.py",  # domain, application: its copy in a private Git repository
        "vault_git.py",
        "cli_vault.py",  # `ppos vault sync`, `start-from` and `check-sheet`
    }


def test_a_restore_locks_the_vault(app: Any, page: Page) -> None:
    add(page)
    name = create_backup(app.state.container.settings).path.name
    add(page, "e2")
    r = page.http.post("/api/backup/restore", json={"name": name, "confirm": True})
    assert r.status_code == 200
    assert page.get("/entries").status_code == 423
    page.open()
    assert len(page.get("/entries").json()["entries"]) == 2
