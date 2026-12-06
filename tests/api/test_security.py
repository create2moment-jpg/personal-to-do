import stat
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure.config import Settings
from ppos.infrastructure.pairing import pairing_secret, reset_pairing
from ppos.shared.clock import FixedClock
from ppos_api.main import create_app
from ppos_api.security import COOKIE, DEVICE_COOKIE, pairing_urls, token_path
from tests.conftest import POSIX_MODES


def _app(tmp_path: Path, clock: FixedClock, **kw: object):  # type: ignore[no-untyped-def]
    dist = tmp_path / "web"
    (dist / "assets").mkdir(parents=True, exist_ok=True)
    (dist / "index.html").write_text("<!doctype html><title>t</title>", encoding="utf-8")
    settings = Settings(local_data_dir=tmp_path / "data", web_dist_dir=dist, **kw)  # type: ignore[arg-type]
    return create_app(settings, clock), settings


def test_token_cookie_host_and_origin(tmp_path: Path, clock: FixedClock) -> None:
    app, settings = _app(tmp_path, clock)
    token = app.state.api_token
    path = token_path(settings)
    assert path.read_text(encoding="utf-8").strip() == token and len(token) >= 32
    assert not POSIX_MODES or stat.S_IMODE(path.stat().st_mode) == 0o600

    c = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 50000))
    assert c.get("/api/tasks").status_code == 401  # no token
    assert c.get("/api/tasks", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert c.get("/api/health").status_code == 401  # even health reveals paths: guarded

    page = c.get("/")  # same-machine peer on a loopback-bound server: the page gets the cookie
    assert page.status_code == 200
    set_cookie = page.headers["set-cookie"].lower()
    assert "httponly" in set_cookie and "samesite=strict" in set_cookie
    assert c.cookies.get(COOKIE) == token
    assert c.get("/api/tasks").status_code == 200  # cookie now works

    # DNS rebinding: a page on evil.example resolving to 127.0.0.1 sends Host: evil.example
    evil = TestClient(app, base_url="http://evil.example:8765")
    assert evil.get("/").status_code == 421
    assert evil.get("/api/tasks", headers={"Authorization": f"Bearer {token}"}).status_code == 421

    # CSRF: state change from a foreign origin is refused even with a valid cookie
    r = c.post("/api/tasks", json={"title": "x"}, headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
    assert (
        c.post(
            "/api/tasks", json={"title": "ok"}, headers={"Origin": "http://127.0.0.1:8765"}
        ).status_code
        == 201
    )
    assert (
        c.post(
            "/api/tasks", json={"title": "dev"}, headers={"Origin": "http://localhost:5173"}
        ).status_code
        == 201
    )

    bearer = TestClient(
        app, base_url="http://localhost:8765", headers={"Authorization": f"Bearer {token}"}
    )
    assert bearer.get("/api/tasks").status_code == 200  # scripts / CLI


def test_token_is_stable_and_overridable(tmp_path: Path, clock: FixedClock) -> None:
    app1, _ = _app(tmp_path, clock)
    app2, _ = _app(tmp_path, clock)
    assert app1.state.api_token == app2.state.api_token  # survives restarts
    app3, _ = _app(tmp_path, clock, api_token="fixed-token-for-automation-000000000")
    assert app3.state.api_token == "fixed-token-for-automation-000000000"


def test_allowed_hosts_and_off_switch(tmp_path: Path, clock: FixedClock) -> None:
    app, _ = _app(tmp_path, clock, allowed_hosts=["mybox.lan"])
    c = TestClient(
        app,
        base_url="http://mybox.lan:8765",
        headers={"Authorization": f"Bearer {app.state.api_token}"},
    )
    assert c.get("/api/tasks").status_code == 200
    off, _ = _app(tmp_path, clock, auth=False)
    assert TestClient(off, base_url="http://anything:1").get("/api/tasks").status_code == 200


def test_installable_app_files_are_served(tmp_path: Path, clock: FixedClock) -> None:
    app, _ = _app(tmp_path, clock)
    dist = tmp_path / "web"
    (dist / "manifest.webmanifest").write_text('{"name": "Personal OS"}', encoding="utf-8")
    (dist / "sw.js").write_text("self.addEventListener('fetch', () => {});", encoding="utf-8")
    c = TestClient(app, base_url="http://127.0.0.1:8765")
    m = c.get("/manifest.webmanifest")
    assert m.status_code == 200 and m.headers["content-type"].startswith(
        "application/manifest+json"
    )
    sw = c.get("/sw.js")
    assert sw.status_code == 200 and "javascript" in sw.headers["content-type"]


def test_token_is_not_handed_to_other_machines(tmp_path: Path, clock: FixedClock) -> None:
    app, settings = _app(tmp_path, clock)
    token = app.state.api_token
    secret = pairing_secret(settings)
    assert secret != token
    # another machine on the LAN reaching a loopback-bound server (e.g. through a proxy):
    # the peer address, not the Host header, decides
    lan = TestClient(app, base_url="http://localhost:8765", client=("192.168.1.20", 50000))
    page = lan.get("/")
    assert page.status_code == 200 and "set-cookie" not in page.headers
    assert lan.get("/api/tasks").status_code == 401
    assert lan.get("/docs").status_code == 401 and lan.get("/openapi.json").status_code == 401
    # ... but the pairing link (printed on the server's console) signs a browser in
    assert lan.get("/?pair=wrong", follow_redirects=False).status_code == 403
    # the API token is not a pairing code
    assert lan.get(f"/?pair={token}", follow_redirects=False).status_code == 403
    paired = lan.get(f"/?pair={secret}&x=1", follow_redirects=False)
    assert paired.status_code == 303 and paired.headers["location"] == "/?x=1"
    low = paired.headers["set-cookie"].lower()
    assert "httponly" in low and "samesite=strict" in low
    assert f"max-age={400 * 24 * 3600}" in low  # lasts: not a session cookie
    assert token not in paired.headers["set-cookie"] and secret not in paired.headers["set-cookie"]
    assert lan.get("/api/tasks").status_code == 200
    assert lan.cookies.get(DEVICE_COOKIE) and lan.cookies.get(COOKIE) is None


def test_reset_signs_every_paired_browser_out(tmp_path: Path, clock: FixedClock) -> None:
    app, settings = _app(tmp_path, clock)
    a = TestClient(app, base_url="http://localhost:8765", client=("192.168.1.20", 50000))
    b = TestClient(app, base_url="http://localhost:8765", client=("192.168.1.21", 50000))
    for c in (a, b):
        assert (
            c.get(f"/?pair={pairing_secret(settings)}", follow_redirects=False).status_code == 303
        )
        assert c.get("/api/tasks").status_code == 200
    old = pairing_secret(settings)
    new = reset_pairing(settings)  # `ppos pair --reset`, while the server keeps running
    assert new != old and pairing_secret(settings) == new
    assert a.get("/api/tasks").status_code == 401 and b.get("/api/tasks").status_code == 401
    assert a.get(f"/?pair={old}", follow_redirects=False).status_code == 403
    assert a.get(f"/?pair={new}", follow_redirects=False).status_code == 303
    assert a.get("/api/tasks").status_code == 200
    assert b.get("/api/tasks").status_code == 401  # only the browser that paired again is back
    # the device list holds hashes only
    text = (settings.local_data_dir / "config" / "devices.json").read_text(encoding="utf-8")
    assert a.cookies.get(DEVICE_COOKIE) not in text


def test_healthz_needs_no_token_and_reveals_nothing(tmp_path: Path, clock: FixedClock) -> None:
    app, _ = _app(tmp_path, clock)
    c = TestClient(app, base_url="http://127.0.0.1:8765", client=("172.17.0.1", 50000))
    r = c.get("/healthz")
    assert r.status_code == 200 and r.json() == {"status": "ok"}
    assert c.get("/api/health").status_code == 401  # the detailed one stays guarded
    evil = TestClient(app, base_url="http://evil.example:8765")
    assert evil.get("/healthz").status_code == 421


def test_pairing_links_name_the_lan_addresses(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("ppos_api.security.lan_addresses", lambda: ["192.168.1.20", "10.0.0.5"])
    urls = pairing_urls("0.0.0.0", 8765, "SECRET")
    assert urls == ["http://192.168.1.20:8765/?pair=SECRET", "http://10.0.0.5:8765/?pair=SECRET"]
    assert pairing_urls("127.0.0.1", 8765, "S") == ["http://127.0.0.1:8765/?pair=S"]
    assert pairing_urls("0.0.0.0", 8765, "S", "http://localhost:9000/") == [
        "http://localhost:9000/?pair=S"
    ]


def test_network_bind_never_sets_the_cookie_automatically(
    tmp_path: Path, clock: FixedClock
) -> None:
    app, settings = _app(tmp_path, clock, host="0.0.0.0", allowed_hosts=["mybox.lan"])
    secret = pairing_secret(settings)
    local = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 1))
    assert "set-cookie" not in local.get("/").headers  # even a loopback peer must pair
    assert local.get("/api/tasks").status_code == 401
    # on a network bind, a plain IP in the Host header is fine (rebinding needs a name) ...
    lan = TestClient(app, base_url="http://192.168.1.5:8765", client=("192.168.1.20", 1))
    assert lan.get(f"/?pair={secret}", follow_redirects=False).status_code == 303
    assert lan.get("/api/tasks").status_code == 200
    # ... but an unlisted name is still refused (DNS rebinding)
    evil = TestClient(app, base_url="http://evil.example:8765", client=("192.168.1.20", 1))
    assert evil.get(f"/?pair={secret}").status_code == 421


def test_require_pairing_and_security_headers(tmp_path: Path, clock: FixedClock) -> None:
    app, settings = _app(tmp_path, clock, require_pairing=True)
    c = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 1))
    page = c.get("/")
    assert "set-cookie" not in page.headers
    csp = page.headers["content-security-policy"]
    assert "default-src 'self'" in csp and "frame-ancestors 'none'" in csp
    assert page.headers["x-content-type-options"] == "nosniff"
    assert page.headers["x-frame-options"] == "DENY"
    assert c.get(f"/?pair={pairing_secret(settings)}", follow_redirects=False).status_code == 303
