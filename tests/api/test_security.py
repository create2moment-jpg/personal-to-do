import stat
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure.config import Settings
from ppos.infrastructure.pairing import (
    CODE_TTL_SECONDS,
    Devices,
    install_id,
    new_pairing_code,
    redeem_pairing_code,
    reset_pairing,
)
from ppos.shared.clock import FixedClock
from ppos_api.main import create_app
from ppos_api.security import COOKIE, DEVICE_COOKIE, MaskPairingCodes, pairing_urls, token_path
from tests.conftest import POSIX_MODES


def _app(tmp_path: Path, clock: FixedClock, **kw: object):  # type: ignore[no-untyped-def]
    dist = tmp_path / "web"
    (dist / "assets").mkdir(parents=True, exist_ok=True)
    (dist / "index.html").write_text("<!doctype html><title>t</title>", encoding="utf-8")
    settings = Settings(local_data_dir=tmp_path / "data", web_dist_dir=dist, **kw)  # type: ignore[arg-type]
    return create_app(settings, clock), settings


def test_token_cookie_host_and_origin(tmp_path: Path, clock: FixedClock) -> None:
    app, settings = _app(
        tmp_path, clock, require_pairing=False
    )  # the explicit opt-out (tests, throw-away setups)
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
    # the Vite dev server's port is another site too, unless development mode is on (M1)
    assert (
        c.post(
            "/api/tasks", json={"title": "dev"}, headers={"Origin": "http://localhost:5173"}
        ).status_code
        == 403
    )
    # ... and so is ANOTHER PORT on localhost (any other local web page or dev server), and `null`
    for foreign in (
        "http://localhost:9999",
        "http://127.0.0.1:9999",
        "http://127.0.0.1",
        "null",
        "file://",
    ):
        r = c.post("/api/tasks", json={"title": "x"}, headers={"Origin": foreign})
        assert r.status_code == 403, foreign
    # the same server under another loopback name is still itself
    assert (
        c.post(
            "/api/tasks", json={"title": "n"}, headers={"Origin": "http://localhost:8765"}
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


def test_origin_must_match_the_servers_own_port(tmp_path: Path, clock: FixedClock) -> None:
    # started with --port 8891 (the Host header says so) while the default setting is 8765
    app, _ = _app(tmp_path, clock, require_pairing=False, allowed_hosts=["mybox.lan"])
    c = TestClient(
        app,
        base_url="http://127.0.0.1:8891",
        headers={"Authorization": f"Bearer {app.state.api_token}"},
    )
    ok = {"title": "ok"}
    assert (
        c.post("/api/tasks", json=ok, headers={"Origin": "http://127.0.0.1:8891"}).status_code
        == 201
    )
    assert (
        c.post("/api/tasks", json=ok, headers={"Origin": "http://localhost:8891"}).status_code
        == 201
    )
    assert c.post("/api/tasks", json=ok, headers={"Origin": "http://[::1]:8891"}).status_code == 201
    assert (
        c.post("/api/tasks", json=ok, headers={"Origin": "http://localhost:8892"}).status_code
        == 403
    )
    assert (
        c.post("/api/tasks", json=ok, headers={"Origin": "http://evil.example:8891"}).status_code
        == 403
    )
    # a configured name behind a proxy on the default port
    proxied = TestClient(
        app,
        base_url="https://mybox.lan",
        headers={"Authorization": f"Bearer {app.state.api_token}"},
    )
    assert (
        proxied.post("/api/tasks", json=ok, headers={"Origin": "https://mybox.lan"}).status_code
        == 201
    )
    assert (
        proxied.post(
            "/api/tasks", json=ok, headers={"Origin": "https://mybox.lan:8443"}
        ).status_code
        == 403
    )


def test_cookie_only_for_a_loopback_host_name_never_for_a_proxied_remote_client(
    tmp_path: Path, clock: FixedClock
) -> None:
    app, _ = _app(tmp_path, clock, require_pairing=False, allowed_hosts=["box.tailnet.ts.net"])
    # a local reverse proxy (peer 127.0.0.1) forwards a remote client: the Host is the public name
    proxied = TestClient(
        app, base_url="http://box.tailnet.ts.net:8765", client=("127.0.0.1", 40000)
    )
    page = proxied.get("/")
    assert page.status_code == 200 and "set-cookie" not in page.headers
    assert proxied.get("/api/tasks").status_code == 401
    for host in ("127.0.0.1", "localhost", "[::1]"):
        local = TestClient(app, base_url=f"http://{host}:8765", client=("127.0.0.1", 40001))
        assert COOKIE in local.get("/").headers["set-cookie"], host


def test_dev_origins_are_trusted_only_in_development_mode(
    tmp_path: Path, clock: FixedClock
) -> None:
    dev_origin = {"Origin": "http://127.0.0.1:5173"}
    for kw, expected in (
        ({}, 403),
        ({"dev": True}, 201),
        ({"cors_origins": [dev_origin["Origin"]]}, 201),
    ):
        app, _ = _app(tmp_path / str(len(kw)) / str(expected), clock, require_pairing=False, **kw)
        c = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 50000))
        c.get("/")  # the page gives the cookie (opt-out of pairing)
        r = c.post("/api/tasks", json={"title": "x"}, headers=dev_origin)
        assert r.status_code == expected, kw
    # `npm run dev`: the Vite proxy forwards the browser's Host (the dev port), so it needs neither
    app, _ = _app(tmp_path / "proxy", clock, require_pairing=False)
    c = TestClient(app, base_url="http://127.0.0.1:5173", client=("127.0.0.1", 50000))
    c.get("/")
    assert c.post("/api/tasks", json={"title": "x"}, headers=dev_origin).status_code == 201


def test_token_is_not_handed_to_other_machines(tmp_path: Path, clock: FixedClock) -> None:
    app, settings = _app(tmp_path, clock)
    token = app.state.api_token
    secret = new_pairing_code(settings)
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
    assert lan.get(f"/?pair={token}", follow_redirects=False).status_code == 403
    paired = lan.get(
        f"/?pair={secret}&x=1",
        follow_redirects=False,
        headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Firefox/130.0"},
    )
    assert paired.status_code == 303 and paired.headers["location"] == "/?x=1"
    low = paired.headers["set-cookie"].lower()
    assert "httponly" in low and "samesite=strict" in low
    assert f"max-age={400 * 24 * 3600}" in low  # lasts: not a session cookie
    assert token not in paired.headers["set-cookie"] and secret not in paired.headers["set-cookie"]
    assert lan.get("/api/tasks").status_code == 200
    assert (
        lan.cookies.get(f"{DEVICE_COOKIE}_{install_id(settings)}")
        and lan.cookies.get(COOKIE) is None
    )
    assert Devices(settings).entries()[0]["label"] == "Firefox on Linux"
    # the code was used up: the same link does not pair a second browser
    other = TestClient(app, base_url="http://localhost:8765", client=("192.168.1.21", 50000))
    assert other.get(f"/?pair={secret}", follow_redirects=False).status_code == 403
    assert other.get("/api/tasks").status_code == 401


def test_pairing_codes_expire_and_work_once(
    tmp_path: Path, clock: FixedClock, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, settings = _app(tmp_path, clock)
    t = 1_000_000.0
    code = new_pairing_code(settings, now=t)
    assert not redeem_pairing_code(settings, "nope", now=t)
    assert not redeem_pairing_code(
        settings, code, now=t + CODE_TTL_SECONDS + 1
    )  # older than ten minutes
    fresh = new_pairing_code(settings, now=t)
    assert redeem_pairing_code(settings, fresh, now=t + CODE_TTL_SECONDS - 1)
    assert not redeem_pairing_code(settings, fresh, now=t + 1)  # used up
    two = new_pairing_code(settings, now=t), new_pairing_code(settings, now=t)
    assert two[0] != two[1] and all(redeem_pairing_code(settings, c, now=t) for c in two)
    # the file holds hashes, not codes
    assert two[0] not in (settings.local_data_dir / "config" / "pairing_codes.json").read_text(
        encoding="utf-8"
    )


def test_wrong_codes_are_braked(tmp_path: Path, clock: FixedClock) -> None:
    app, settings = _app(tmp_path, clock)
    lan = TestClient(app, base_url="http://localhost:8765", client=("192.168.1.20", 50000))
    codes = [lan.get(f"/?pair=wrong{n}", follow_redirects=False).status_code for n in range(25)]
    assert codes[:20] == [403] * 20 and codes[20:] == [429] * 5
    assert (
        lan.get(f"/?pair={new_pairing_code(settings)}", follow_redirects=False).status_code == 429
    )


def test_each_paired_browser_can_be_listed_and_revoked_and_reset_signs_everyone_out(
    tmp_path: Path, clock: FixedClock
) -> None:
    app, settings = _app(tmp_path, clock)
    a = TestClient(app, base_url="http://localhost:8765", client=("192.168.1.20", 50000))
    b = TestClient(app, base_url="http://localhost:8765", client=("192.168.1.21", 50000))
    for c in (a, b):
        assert (
            c.get(f"/?pair={new_pairing_code(settings)}", follow_redirects=False).status_code == 303
        )
        assert c.get("/api/tasks").status_code == 200
    rows = Devices(settings).entries()
    assert len(rows) == 2 and rows[0]["id"] != rows[1]["id"]
    assert Devices(settings).revoke(rows[0]["id"]) and not Devices(settings).revoke("nope")
    assert a.get("/api/tasks").status_code == 401 and b.get("/api/tasks").status_code == 200
    pending = new_pairing_code(settings)
    reset_pairing(settings)  # `ppos pair --reset`, while the server keeps running
    assert b.get("/api/tasks").status_code == 401
    assert (
        a.get(f"/?pair={pending}", follow_redirects=False).status_code == 403
    )  # unused codes are cancelled
    # the device list holds hashes only
    text = (settings.local_data_dir / "config" / "devices.json").read_text(encoding="utf-8")
    key = b.cookies.get(f"{DEVICE_COOKIE}_{install_id(settings)}") or ""
    assert key and key.split(".")[-1] not in text


def test_access_log_never_shows_a_pairing_code() -> None:
    import logging

    rec = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        "",
        0,
        '%s - "%s %s HTTP/%s" %d',
        ("1.2.3.4:5", "GET", "/?pair=SECRETCODE&x=1", "1.1", 303),
        None,
    )
    assert MaskPairingCodes().filter(rec)
    assert "SECRETCODE" not in rec.getMessage() and "pair=***&x=1" in rec.getMessage()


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
    secret = new_pairing_code(settings)
    local = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 1))
    assert "set-cookie" not in local.get("/").headers  # even a loopback peer must pair
    assert local.get("/api/tasks").status_code == 401
    # on a network bind, a plain IP in the Host header is fine (rebinding needs a name) ...
    lan = TestClient(app, base_url="http://192.168.1.5:8765", client=("192.168.1.20", 1))
    assert lan.get(f"/?pair={secret}", follow_redirects=False).status_code == 303
    assert lan.get("/api/tasks").status_code == 200
    secret = new_pairing_code(settings)
    # ... but an unlisted name is still refused (DNS rebinding)
    evil = TestClient(app, base_url="http://evil.example:8765", client=("192.168.1.20", 1))
    assert evil.get(f"/?pair={secret}").status_code == 421


def test_require_pairing_and_security_headers(tmp_path: Path, clock: FixedClock) -> None:
    app, settings = _app(tmp_path, clock)  # pairing is required by default
    assert settings.require_pairing
    c = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 1))
    page = c.get("/")
    assert "set-cookie" not in page.headers
    csp = page.headers["content-security-policy"]
    assert "default-src 'self'" in csp and "frame-ancestors 'none'" in csp
    assert page.headers["x-content-type-options"] == "nosniff"
    assert page.headers["x-frame-options"] == "DENY"
    assert c.get("/api/tasks").status_code == 401  # another user of this computer gets nothing
    assert c.get(f"/?pair={new_pairing_code(settings)}", follow_redirects=False).status_code == 303
    assert c.get("/api/tasks").status_code == 200


def _pair(app, settings, ip: str = "192.168.1.20", ua: str = "Mozilla/5.0 Firefox/130.0"):  # type: ignore[no-untyped-def]
    c = TestClient(app, base_url="http://localhost:8765", client=(ip, 50000))
    r = c.get(
        f"/?pair={new_pairing_code(settings)}", follow_redirects=False, headers={"User-Agent": ua}
    )
    assert r.status_code == 303
    return c


def test_opening_another_link_in_a_paired_browser_keeps_its_device_and_signs_nobody_out(
    tmp_path: Path, clock: FixedClock
) -> None:
    """M2: `ppos serve` opens a fresh link on every start; the same browser must stay one device."""
    app, settings = _app(tmp_path, clock)
    phone = _pair(app, settings, "192.168.1.21")
    desktop = _pair(app, settings)
    for _ in range(60):  # 60 `ppos serve` starts
        r = desktop.get(f"/?pair={new_pairing_code(settings)}&x=1", follow_redirects=False)
        assert r.status_code == 303 and r.headers["location"] == "/?x=1"
        assert "set-cookie" not in r.headers  # no new device key
    assert len(Devices(settings).entries()) == 2
    assert phone.get("/api/tasks").status_code == 200  # still signed in
    assert desktop.get("/api/tasks").status_code == 200
    # a link that is old or used twice, opened in the paired browser, simply continues to the app
    assert desktop.get("/?pair=old-link", follow_redirects=False).status_code == 303


def test_a_full_device_list_refuses_instead_of_signing_somebody_out(
    tmp_path: Path, clock: FixedClock, monkeypatch: pytest.MonkeyPatch
) -> None:
    import ppos.infrastructure.pairing as pairing
    import ppos_api.security as security

    monkeypatch.setattr(pairing, "MAX_DEVICES", 2)
    monkeypatch.setattr(security, "MAX_DEVICES", 2)
    app, settings = _app(tmp_path, clock)
    first, second = _pair(app, settings, "192.168.1.21"), _pair(app, settings, "192.168.1.22")
    third = TestClient(app, base_url="http://localhost:8765", client=("192.168.1.23", 50000))
    code = new_pairing_code(settings)
    r = third.get(f"/?pair={code}", follow_redirects=False, headers={"Accept": "text/html"})
    assert r.status_code == 409 and "ppos pair --revoke" in r.text
    assert redeem_pairing_code(settings, code)  # the code was not used up
    assert (
        first.get("/api/tasks").status_code == 200 and second.get("/api/tasks").status_code == 200
    )


def test_the_api_token_cookie_is_not_a_key_when_pairing_is_on(
    tmp_path: Path, clock: FixedClock
) -> None:
    """m3: an old `ppos_token` cookie cannot be revoked, so only the header is accepted."""
    app, _ = _app(tmp_path, clock)
    token = app.state.api_token
    old = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 50000))
    old.cookies.set(COOKIE, token)
    assert old.get("/api/tasks").status_code == 401
    page = old.get("/")
    assert "ppos_token=" in page.headers.get("set-cookie", "")  # and the stale cookie is cleared
    bearer = TestClient(
        app, base_url="http://127.0.0.1:8765", headers={"Authorization": f"Bearer {token}"}
    )
    assert bearer.get("/api/tasks").status_code == 200


def test_pairing_brake_is_per_client_and_valid_codes_still_work_for_others(
    tmp_path: Path, clock: FixedClock
) -> None:
    """m4: one noisy client cannot lock everybody else out."""
    app, settings = _app(tmp_path, clock)
    attacker = TestClient(app, base_url="http://localhost:8765", client=("192.168.1.66", 50000))
    codes = [attacker.get(f"/?pair=w{n}", follow_redirects=False).status_code for n in range(22)]
    assert codes[:20] == [403] * 20 and codes[20:] == [429, 429]
    _pair(app, settings, "192.168.1.20")  # a real user on another address is fine


def test_a_reused_link_shows_a_page_not_json(tmp_path: Path, clock: FixedClock) -> None:
    """m9."""
    app, settings = _app(tmp_path, clock)
    code = new_pairing_code(settings)
    a = TestClient(app, base_url="http://localhost:8765", client=("192.168.1.20", 50000))
    assert a.get(f"/?pair={code}", follow_redirects=False).status_code == 303
    b = TestClient(app, base_url="http://localhost:8765", client=("192.168.1.21", 50000))
    r = b.get(f"/?pair={code}", follow_redirects=False, headers={"Accept": "text/html"})
    assert r.status_code == 403 and r.headers["content-type"].startswith("text/html")
    assert "ppos pair" in r.text and "{" not in r.text.split("</style>")[-1]
    j = b.get(f"/?pair={code}", follow_redirects=False, headers={"Accept": "application/json"})
    assert j.status_code == 403 and "detail" in j.json()


def _browser(app, ip: str = "192.168.1.20"):  # type: ignore[no-untyped-def]
    return TestClient(app, base_url="http://localhost:8765", client=(ip, 50000))


def test_two_installs_do_not_sign_each_other_out(tmp_path: Path, clock: FixedClock) -> None:
    """NM3: cookies are shared by every port on 127.0.0.1; each install has its own cookie name."""
    app1, s1 = _app(tmp_path / "one", clock)
    app2, s2 = _app(tmp_path / "two", clock)
    assert install_id(s1) != install_id(s2) and install_id(s1) == install_id(s1)
    one, two = _browser(app1), _browser(app2)
    assert one.get(f"/?pair={new_pairing_code(s1)}", follow_redirects=False).status_code == 303
    # the very same browser (one cookie jar) is paired with the second copy as well
    for name, value in list(one.cookies.items()):
        two.cookies.set(name, value)
    assert two.get("/api/tasks").status_code == 401  # the first copy's cookie is no key here
    assert two.get(f"/?pair={new_pairing_code(s2)}", follow_redirects=False).status_code == 303
    for name, value in list(two.cookies.items()):
        one.cookies.set(name, value)
    assert one.get("/api/tasks").status_code == 200 and two.get("/api/tasks").status_code == 200
    # starting a copy again (it opens a fresh link) adds no device: each recognises its own cookie
    assert one.get(f"/?pair={new_pairing_code(s1)}", follow_redirects=False).status_code == 303
    assert two.get(f"/?pair={new_pairing_code(s2)}", follow_redirects=False).status_code == 303
    assert Devices(s1).count() == 1 and Devices(s2).count() == 1


def test_a_cookie_of_another_install_is_refused_and_the_old_cookie_name_still_works(
    tmp_path: Path, clock: FixedClock
) -> None:
    app, settings = _app(tmp_path, clock)
    iid = install_id(settings)
    key = Devices(settings).register(label="Firefox")
    c = _browser(app)
    c.cookies.set(
        f"{DEVICE_COOKIE}_{iid}", f"ffffffffffff.{key}"
    )  # made by (or for) another install
    assert c.get("/api/tasks").status_code == 401
    old = _browser(app, "192.168.1.22")  # paired by an earlier version: the plain name
    old.cookies.set(DEVICE_COOKIE, key)
    page = old.get("/")
    assert old.get("/api/tasks").status_code == 200
    assert f"{DEVICE_COOKIE}_{iid}=" in page.headers["set-cookie"]  # moved to this install's cookie
    # N2: and the old, unscoped cookie is deleted in the same answer
    cleared = [h for h in page.headers.get_list("set-cookie") if h.startswith(f"{DEVICE_COOKIE}=")]
    assert cleared and "Max-Age=0" in cleared[0]
    # a leftover next to the new cookie is cleared too, and the new cookie is not touched
    old.cookies.set(DEVICE_COOKIE, key)
    again = old.get("/")
    assert any(
        h.startswith(f"{DEVICE_COOKIE}=") and "Max-Age=0" in h
        for h in again.headers.get_list("set-cookie")
    )
    assert old.get("/api/tasks").status_code == 200


def test_last_seen_is_written_at_most_every_ten_minutes(tmp_path: Path, clock: FixedClock) -> None:
    _, settings = _app(tmp_path, clock)
    devices = Devices(settings)
    key = devices.register()
    assert devices.entries()[0]["last_seen"] == ""
    assert devices.check(key)
    first = devices.entries()[0]["last_seen"]
    assert first
    path = settings.local_data_dir / "config" / "devices.json"
    before = path.stat().st_mtime_ns
    assert devices.check(key) and path.stat().st_mtime_ns == before  # not written again at once


def test_a_pairing_link_can_carry_the_name_of_the_browser(
    tmp_path: Path, clock: FixedClock
) -> None:
    """P3: `ppos pair --label NAME` names the browser it signs in; else its own name is used."""
    app, settings = _app(tmp_path, clock)
    named = _browser(app)
    r = named.get(
        f"/?pair={new_pairing_code(settings, label='  work   laptop ')}", follow_redirects=False
    )
    assert r.status_code == 303
    plain = _browser(app, "192.168.1.21")
    plain.get(
        f"/?pair={new_pairing_code(settings)}",
        follow_redirects=False,
        headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Firefox/130.0"},
    )
    assert [d["label"] for d in Devices(settings).entries()] == ["work laptop", "Firefox on Linux"]
