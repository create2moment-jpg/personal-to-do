"""Findings N1 to N11 of the second review of the vault. Entries are made up."""

from __future__ import annotations

import logging
from copy import deepcopy
from pathlib import Path
from typing import Any

import pytest
from uvicorn.config import LOGGING_CONFIG

from ppos import cli
from ppos.domain import secrets_vault as v
from ppos.infrastructure import age_cipher, age_worker, backup
from ppos.infrastructure.age_cipher import AgeCipher
from ppos.infrastructure.vault_store import VaultStore
from tests.api.test_secrets_vault_api import (
    BASE,
    FREE,
    GETS,
    POSTS,
    Page,
    add,
    app,  # noqa: F401 - fixture
    make_app,
    page,  # noqa: F401 - fixture
)
from tests.vaultkit import HEAD, MARK, OTHER, PASS, POSIX


def vault_dir(app: Any) -> Path:
    return Path(app.state.container.settings.local_data_dir) / "vault"


def sealed_with(work: int) -> bytes:
    return HEAD.replace(b" 18", b" %d" % work) + b"x"


# ------------------------------------------------------------------ N1: the race
@pytest.mark.parametrize("path", [p for p in (*GETS, *POSTS) if p not in (*FREE, "/lock")])
def test_n1_a_request_from_before_a_lock_ends_there(
    app: Any,
    page: Page,
    monkeypatch: pytest.MonkeyPatch,
    path: str,
) -> None:
    add(page, secret="kept")
    if path in ("/entries/restore", "/entries/delete-forever"):
        page.post("/entries/delete", {"id": "e1", "base_revision": 1})
    other = Page(app)
    vault = app.state.container.secrets_vault
    before = (vault_dir(app) / "vault.age").read_bytes()
    real, passed = vault.check_window, []

    def check(*args: Any, **kw: Any) -> None:
        real(*args, **kw)
        if not passed:  # the gate let it in; now "Lock now", and another window unlocks
            passed.append(1)
            assert other.post("/lock").status_code == 200
            assert other.open().status_code == 200

    monkeypatch.setattr(vault, "check_window", check)
    body = {**POSTS.get(path, {})}
    if path == "/entries/delete-forever":
        body["base_revision"] = 2
    r = page.get(path) if path in GETS else page.post(path, body)
    assert passed and r.status_code == 423, r.text
    assert (vault_dir(app) / "vault.age").read_bytes() == before
    assert other.get("/entries").status_code == 200


# ------------------------------------------- N2: the new passphrase is forgotten
def forgotten(app: Any, page: Page) -> str:
    """Changed to OTHER, which nobody remembers. Returns the version that PASS opens."""
    add(page, secret="kept")
    page.post("/passphrase", {"current": PASS, "new": OTHER})
    page.post("/lock")
    versions = VaultStore(vault_dir(app).parent).versions()
    return versions[1].name


def test_n2_the_answer_names_the_way_out(app: Any, page: Page) -> None:
    old = forgotten(app, page)
    r = page.post("/unlock", {"passphrase": PASS, "version": old})
    assert (r.status_code, r.json()["error"]) == (423, "VaultNeedsCurrentError")
    assert "ppos vault set-aside" in r.json()["detail"]
    assert "set-aside" not in page.post("/unlock", {"passphrase": PASS}).text  # a typing mistake
    page.post("/unlock", {"passphrase": PASS})
    assert "ppos vault set-aside" in page.post("/unlock", {"passphrase": PASS}).json()["detail"]


def test_n2_set_aside_asks_moves_and_the_old_passphrase_opens(
    app: Any,
    page: Page,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    old = forgotten(app, page)
    folder = vault_dir(app)
    current = (folder / "vault.age").read_bytes()
    kept = {p.name: p.read_bytes() for p in (folder / "versions").iterdir()}
    command = ["--data-dir", str(folder.parent), "vault", "set-aside"]
    monkeypatch.setattr(cli, "_interactive", lambda: False)
    assert cli.main(command) == 1  # nobody there to ask
    monkeypatch.setattr(cli, "_interactive", lambda: True)
    monkeypatch.setattr("builtins.input", lambda *_: "n")
    assert cli.main(command) == 1
    assert (folder / "vault.age").read_bytes() == current
    monkeypatch.setattr("builtins.input", lambda *_: "yes")
    assert cli.main(command) == 0
    assert "Nothing was deleted" in capsys.readouterr().out
    assert not (folder / "vault.age").exists()
    after = {p.name: p.read_bytes() for p in (folder / "versions").iterdir()}
    assert after == kept and current in after.values()
    assert cli.main(command) == 1  # no current file: a clear message, no traceback
    assert page.get("/status").json()["state"] == "versions_only"
    r = page.post("/unlock", {"passphrase": PASS, "version": old})
    assert r.status_code == 200
    page.http.headers["X-PPOS-Vault"] = r.json()["session"]
    assert page.post("/entries/reveal", POSTS["/entries/reveal"]).json() == {"value": "kept"}


def test_n2_set_aside_keeps_a_file_that_was_never_a_version(tmp_path: Path) -> None:
    (tmp_path / "vault").mkdir()
    (tmp_path / "vault" / "vault.age").write_bytes(sealed_with(18))
    name = VaultStore(tmp_path).set_aside()
    assert name.endswith(".outside.age")
    assert (tmp_path / "vault" / "versions" / name).read_bytes() == sealed_with(18)
    with pytest.raises(v.VaultFileError, match="no vault file"):
        VaultStore(tmp_path).set_aside()


def test_n2_set_aside_does_not_remove_what_it_could_not_keep(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "vault").mkdir()
    file = tmp_path / "vault" / "vault.age"
    file.write_bytes(sealed_with(18))
    monkeypatch.setattr(VaultStore, "_keep", lambda *_, **__: None)
    with pytest.raises(v.VaultFileError):
        VaultStore(tmp_path).set_aside()
    assert file.read_bytes() == sealed_with(18)


# ----------------------------------------------------- N3: a file from a faster computer
def test_n3_the_note_allows_two_more_and_the_owner_may_go_to_the_maximum(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    note = tmp_path / "vault_cost"
    cipher = AgeCipher(note)
    monkeypatch.setattr(cipher, "_run", lambda *_: (0, b"ok"))
    note.write_text("18")
    with pytest.raises(v.VaultCostlyError) as caught:
        cipher.decrypt(sealed_with(21), b"")
    assert caught.value.needs_mb == 2048
    assert cipher.decrypt(sealed_with(20), b"") == b"ok"
    note.write_text("18")
    assert cipher.decrypt(sealed_with(22), b"", anyway=True) == b"ok"
    assert note.read_text() == "22"  # it was the owner's
    with pytest.raises(v.VaultFileError) as refused:
        cipher.decrypt(sealed_with(23), b"", anyway=True)
    assert not isinstance(refused.value, v.VaultCostlyError)


def test_n3_the_api_asks_first(
    app: Any,
    page: Page,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cipher = app.state.container.secrets_vault._cipher
    real = cipher.decrypt

    def decrypt(blob: bytes, passphrase: bytes, *, anyway: bool = False) -> bytes:
        if not anyway:
            raise v.VaultCostlyError(21)
        return bytes(real(blob, passphrase))

    page.post("/lock")
    monkeypatch.setattr(cipher, "decrypt", decrypt)
    r = page.post("/unlock", {"passphrase": PASS})
    assert (r.status_code, r.json()["error"]) == (422, "VaultCostlyError")
    assert r.json()["needs_mb"] == 2048
    assert page.post("/unlock", {"passphrase": PASS, "open_anyway": True}).status_code == 200


# --------------------------------------------------------------------- N4: slow tries
SLOW = age_cipher.TOOK_TOO_LONG if hasattr(age_cipher, "TOOK_TOO_LONG") else -1


def tries(cipher: AgeCipher, monkeypatch: pytest.MonkeyPatch, *answers: tuple[int, bytes]) -> Any:
    left = list(answers)
    monkeypatch.setattr(cipher, "_run", lambda *_: left.pop(0))
    return left


def test_n4_a_timeout_is_one_lost_try(monkeypatch: pytest.MonkeyPatch) -> None:
    cipher = AgeCipher()
    assert age_cipher.TIMEOUT == 120
    tries(cipher, monkeypatch, (SLOW, b""), (0, sealed_with(18)))
    assert cipher.encrypt(b"", b"", strong=True) == sealed_with(18)
    left = tries(cipher, monkeypatch, (0, sealed_with(16)), (SLOW, b""), (0, sealed_with(18)))
    assert cipher.encrypt(b"", b"") == sealed_with(16)  # good enough, and in hand
    assert len(left) == 1
    tries(cipher, monkeypatch, (0, sealed_with(16)), (SLOW, b""), (0, sealed_with(18)))
    assert cipher.encrypt(b"", b"", strong=True) == sealed_with(18)
    left = tries(cipher, monkeypatch, *[(SLOW, b"")] * 5)
    with pytest.raises(v.VaultFileError, match="too long"):
        cipher.encrypt(b"", b"")
    assert len(left) == 3  # two lost tries are four minutes: say so instead of going on
    tries(cipher, monkeypatch, (SLOW, b""), (0, b"open"))
    assert cipher.decrypt(sealed_with(18), b"") == b"open"
    tries(cipher, monkeypatch, *[(SLOW, b"")] * 3)
    with pytest.raises(v.VaultFileError, match="too long"):
        cipher.decrypt(sealed_with(18), b"")


def test_n4_the_helper_really_reports_a_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(age_cipher, "TIMEOUT", 0.001)
    assert AgeCipher()._run("decrypt", b"", b"") == (SLOW, b"")
    assert SLOW not in vars(age_worker).values()


# ----------------------------------------------------------- N5: lock without a session
def test_n5_any_paired_page_can_lock_but_only_the_page(app: Any, page: Page) -> None:
    other = Page(app)
    for headers in ({"Origin": "http://127.0.0.1:9999"}, {"Origin": ""}):
        assert other.post("/lock", headers=headers).status_code == 403
    assert page.get("/entries").status_code == 200
    assert other.post("/lock").status_code == 200
    assert page.get("/entries").status_code == 423


# ------------------------------------------------------- N6: nothing in the address
def test_n6_a_query_is_refused_and_the_request_line_masked(
    page: Page,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    for path in GETS:
        r = page.get(f"{path}?secret={MARK}")
        assert r.status_code == 403 and MARK not in r.text
    assert page.post(f"/entries/read?x={MARK}", {"id": "e1"}).status_code == 403
    assert page.get(f"/{MARK}").status_code == 404
    assert page.get(f"/entries/{MARK}").status_code == 404
    ours = [r for r in caplog.records if r.name.split(".")[0] not in ("httpx", "httpcore")]
    assert ours and not any(MARK in str(r.__dict__) for r in ours)
    assert any(getattr(r, "path", "") == f"{BASE}/entries" for r in ours)


def test_n6_the_access_log_is_masked_too(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    used: dict[str, Any] = {}
    monkeypatch.setattr("uvicorn.run", lambda *_, **kw: used.update(kw))
    monkeypatch.setattr(cli, "_port_free", lambda *_: True)
    cli.main(["--data-dir", str(tmp_path / "data"), "serve", "--no-open", "--verbose"])
    config = used["log_config"]
    assert config != LOGGING_CONFIG
    chain = logging.Filterer()
    for name in config["handlers"]["access"]["filters"]:
        spec = deepcopy(config["filters"][name])
        module, _, cls = spec.pop("()").rpartition(".")
        chain.addFilter(getattr(__import__(module, fromlist=[cls]), cls)(**spec))

    def shown(path: str) -> str:
        args = ("127.0.0.1:5", "GET", path, "1.1", 200)
        record = logging.LogRecord(
            "uvicorn.access", 20, "", 0, '%s - "%s %s HTTP/%s" %d', args, None
        )
        assert chain.filter(record)
        return record.getMessage()

    assert f"{BASE}/entries HTTP" in shown(f"{BASE}/entries")
    for path in (
        f"/entries?x={MARK}",
        f"/{MARK}",
        f"/entries/{MARK}?y=1",
        f"?{MARK}",
        f"/a/{MARK}",
    ):
        assert MARK not in shown(BASE + path) and BASE in shown(BASE + path)
    assert "/api/tasks?q=1" in shown("/api/tasks?q=1")
    assert MARK not in shown(f"/?pair={MARK}")


# ------------------------------------------------- N7 and N11: restore without a file
def test_n7_a_restore_leaves_the_versions_only_state(app: Any, page: Page) -> None:
    settings = app.state.container.settings
    add(page, "e1")
    archive = backup.create_backup(settings).path
    in_backup = (vault_dir(app) / "vault.age").read_bytes()
    add(page, "e2")
    newest = VaultStore(settings.local_data_dir).set_aside()
    r = page.http.post("/api/backup/restore", json={"name": archive.name, "confirm": True})
    assert r.status_code == 200
    st = page.get("/status").json()
    assert st["state"] == "versions_only"  # not quietly back at the state of the backup
    assert st["versions"][0]["name"] == newest
    assert in_backup in [p.read_bytes() for p in (vault_dir(app) / "versions").iterdir()]


@pytest.mark.skipif(not POSIX, reason="links")
def test_n11_an_unreadable_version_does_not_stop_a_restore(app: Any, page: Page) -> None:
    settings = app.state.container.settings
    add(page, "e1")
    archive = backup.create_backup(settings).path
    add(page, "e2")
    live = (vault_dir(app) / "vault.age").read_bytes()
    broken = sorted((vault_dir(app) / "versions").iterdir())[-2]
    broken.unlink()
    broken.symlink_to("/nonexistent")
    backup.restore_backup(settings, archive, force=True)
    assert (vault_dir(app) / "vault.age").read_bytes() == live


# --------------------------------------------------------------- N8: more proxies
@pytest.mark.parametrize(
    "name",
    [
        "X-Forwarded-Proto", "X-Forwarded-Server", "X-Forwarded-Port", "X-Forwarded-By",
        "CF-Connecting-IP", "CF-Ray", "CDN-Loop", "True-Client-IP", "X-Client-IP",
        "X-Cluster-Client-IP", "X-Original-Forwarded-For", "X-Original-Host", "X-Original-URL",
        "X-Envoy-External-Address", "Tailscale-User-Login", "Fly-Client-IP", "Fastly-Client-IP",
        "X-Forwarded", "Forwarded-For", "X-ProxyUser-IP", "X-Amzn-Trace-Id", "X-Scheme",
        "Proxy-Connection",
    ],
)  # fmt: skip
def test_n8_requests_through_a_proxy_are_refused(page: Page, name: str) -> None:
    assert page.get("/entries", headers={name: "x"}).status_code == 403


# ------------------------------------------------- N9: the token belongs to one browser
def test_n9_a_token_does_not_work_in_another_paired_browser(app: Any, page: Page) -> None:
    other = Page(app)
    token = page.http.headers["X-PPOS-Vault"]
    assert other.get("/entries", headers={"X-PPOS-Vault": token}).status_code == 423
    assert other.get("/status", headers={"X-PPOS-Vault": token}).json()["this_window"] is False
    assert page.get("/entries").status_code == 200


def test_n9_a_second_window_of_the_same_browser_unlocks_for_itself(app: Any, page: Page) -> None:
    first = page.http.headers["X-PPOS-Vault"]
    second = page.open().json()["session"]
    assert first != second
    for token in (first, second):
        assert page.get("/entries", headers={"X-PPOS-Vault": token}).status_code == 200


# ----------------------------------------------------------- N10: how long to wait
def test_n10_the_wait_is_a_number(app: Any, page: Page) -> None:
    for _ in range(5):
        page.post("/unlock", {"passphrase": "wrong one"})
    r = page.post("/unlock", {"passphrase": PASS})
    assert (r.status_code, r.json()["error"]) == (429, "TooManyAttemptsError")
    assert 1 <= r.json()["retry_after"] <= 3
    assert r.headers["retry-after"] == str(r.json()["retry_after"])
    app.state.container.secrets_vault._now.t += r.json()["retry_after"]
    assert page.post("/unlock", {"passphrase": PASS}).status_code == 200


# ----------------------------------------------------------- two workspaces in one process
def test_two_workspaces_do_not_share_a_vault_session(tmp_path: Path, clock: Any) -> None:
    a, b = (Page(make_app(tmp_path / n, clock)) for n in "ab")
    assert a.open("/create").status_code == b.open("/create").status_code == 201
    assert a.post("/lock").status_code == 200
    assert a.get("/entries").status_code == 423 and b.get("/entries").status_code == 200
