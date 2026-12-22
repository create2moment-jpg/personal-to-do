"""The vault's sync over the API and in the terminal (docs/specs/vault.md, sections 7 and 15)."""

from __future__ import annotations

import logging
import sqlite3
import time
from pathlib import Path
from typing import Any

import pytest

from ppos.cli import main
from ppos.domain.vault_sync import WARNINGS
from ppos.infrastructure import age_cipher
from ppos.shared.clock import FixedClock
from tests.api.test_secrets_vault_api import Page, add, make_app
from tests.synckit import bare, blob_of, commits
from tests.vaultkit import MARK, OTHER, PASS, QuickCipher


@pytest.fixture(autouse=True)
def _own_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / "home").mkdir()
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    return bare(tmp_path / "remote-7f3a.git")


@pytest.fixture
def page(tmp_path: Path, clock: FixedClock) -> Page:
    p = Page(make_app(tmp_path / "one", clock))
    assert p.open("/create").status_code == 201
    return p


def settled(p: Page) -> dict[str, Any]:
    """As the screen does it: ask ``status`` until nothing runs any more."""
    until = time.monotonic() + 30
    while time.monotonic() < until:
        sync: dict[str, Any] = p.get("/status").json()["sync"]
        if sync["state"] not in ("running", "pending"):
            return sync
        time.sleep(0.05)
    raise AssertionError(sync)


def test_from_set_up_to_disconnect(page: Page, repo: Path) -> None:
    assert page.get("/status").json()["sync"] == {
        "state": "off", "reason": None, "message": None, "kind": None, "public": None,
        "last_ok": None, "both_changed": [], "notice": None,
    }  # fmt: skip
    found = page.post("/sync/test", {"address": str(repo)}).json()
    assert found == {
        "found": "empty", "same": False, "kind": "folder", "public": None, "passphrase": "strong",
        "own_warning": None, "warnings": list(WARNINGS),
    }  # fmt: skip
    assert page.post("/sync/connect", {"address": str(repo)}).status_code == 422
    r = page.post("/sync/connect", {"address": str(repo), "understood": True})
    assert r.status_code == 200 and r.json()["sync"]["state"] in ("running", "synced")
    sync = settled(page)
    assert sync["state"] == "synced" and sync["last_ok"] and commits(repo) == 1
    again = page.post("/sync/connect", {"address": str(repo), "understood": True})
    assert again.status_code == 409
    add(page, secret=MARK)
    assert page.post("/sync/now").status_code == 200
    assert settled(page)["state"] == "synced" and commits(repo) == 2
    assert page.post("/sync/pause", {"paused": True}).json()["sync"]["state"] == "paused"
    assert page.post("/sync/now").status_code == 409
    page.post("/sync/pause", {"paused": False})
    assert settled(page)["state"] == "synced"
    weak = page.post("/passphrase", {"current": PASS, "new": "my dog likes cheese"})
    assert weak.status_code == 422 and "generated words" in weak.json()["detail"]
    assert page.post("/sync/disconnect").json()["sync"]["state"] == "off"
    assert page.post("/sync/now").status_code == 409
    for r in page.seen:
        assert "remote-7f3a" not in r.text and r.headers["cache-control"] == "no-store"


def test_a_second_computer_and_another_passphrase(
    tmp_path: Path, clock: FixedClock, page: Page, repo: Path
) -> None:
    page.post("/sync/connect", {"address": str(repo), "understood": True})
    settled(page)
    two = Page(make_app(tmp_path / "two", clock))
    body = {"address": str(repo), "passphrase": OTHER, "understood": True}
    assert two.post("/sync/start-from", body).status_code == 422
    assert two.get("/status").json()["state"] == "none"
    assert two.post("/sync/start-from", {**body, "understood": False}).status_code == 422
    r = two.post("/sync/start-from", {**body, "passphrase": PASS})
    assert r.status_code == 200 and r.json()["state"] == "unlocked" and r.json()["this_window"]
    two.http.headers["X-PPOS-Vault"] = r.json()["session"]
    assert two.post("/sync/start-from", {**body, "passphrase": PASS}).status_code == 409

    r = two.post("/passphrase", {"current": PASS, "new": OTHER})
    two.http.headers["X-PPOS-Vault"] = r.json()["session"]
    two.post("/sync/now")
    settled(two)
    page.post("/sync/now")
    sync = settled(page)
    assert (sync["state"], sync["reason"]) == ("waiting", "passphrase") and sync["message"]
    old = page.http.headers["X-PPOS-Vault"]
    assert page.post("/sync/open-theirs", {"passphrase": "wrong"}).status_code == 422
    r = page.post("/sync/open-theirs", {"passphrase": OTHER})
    assert r.status_code == 200 and r.json()["session"] != old
    assert page.get("/entries").status_code == 423  # as after changing the passphrase
    page.http.headers["X-PPOS-Vault"] = r.json()["session"]
    assert page.get("/entries").status_code == 200 and settled(page)["state"] == "synced"


def test_a_failure_says_what_to_do_and_nothing_about_the_address(
    page: Page, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    cases = {str(tmp_path / "remote-7f3a"): 502, "https://a:b@remote-7f3a/v": 422}
    for address, code in cases.items():
        for path, more in (("/sync/test", {}), ("/sync/connect", {"understood": True})):
            r = page.post(path, {"address": address, **more})
            assert r.status_code == code and "remote-7f3a" not in r.text
    r = page.post("/sync/test", {"address": str(tmp_path / "no")})
    assert r.json()["reason"] == "not_found"
    ours = [r.getMessage() for r in caplog.records if r.name.startswith("ppos")]
    assert "remote-7f3a" not in "".join(ours)


def test_an_own_passphrase_needs_a_separate_yes(page: Page, repo: Path) -> None:
    own = "we fed eleven purple herons behind the shed"
    r = page.post("/passphrase", {"current": PASS, "new": own})  # no sync yet: no question
    page.http.headers["X-PPOS-Vault"] = r.json()["session"]
    found = page.post("/sync/test", {"address": str(repo)}).json()
    assert found["passphrase"] == "own" and "famous lines" in found["own_warning"]
    body = {"address": str(repo), "understood": True}
    r = page.post("/sync/connect", body)
    assert (r.status_code, r.json()["error"]) == (422, "OwnPassphraseError")
    page.post("/sync/connect", {**body, "own_passphrase_ok": True})
    assert settled(page)["state"] == "synced"
    change = {"current": own, "new": own + " again"}
    r = page.post("/passphrase", change)
    assert (r.status_code, r.json()["error"]) == (422, "OwnPassphraseError")
    r = page.post("/passphrase", {**change, "own_passphrase_ok": True})
    assert r.status_code == 200


def test_check_my_sheet(page: Page) -> None:
    assert page.post("/check-sheet", {"passphrase": PASS}).json() == {"opens": True}
    assert page.post("/check-sheet", {"passphrase": OTHER}).status_code == 422


def test_the_audit_log_and_the_database_know_nothing_of_the_sync(
    page: Page, repo: Path, tmp_path: Path
) -> None:
    page.post("/sync/connect", {"address": str(repo), "understood": True})
    settled(page)
    db = sqlite3.connect(tmp_path / "one" / "data" / "db" / "ppos.sqlite3")
    dump = "\n".join(db.iterdump())
    db.close()
    assert "remote-7f3a" not in dump and "vault-sync" not in dump


# --------------------------------------------------------------------- the terminal
def test_the_commands(
    tmp_path: Path, repo: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr("ppos.bootstrap.AgeCipher", lambda _note: QuickCipher())
    assert age_cipher.work_factor(b"") is None
    secret = tmp_path / "words.txt"
    secret.write_text(PASS + "\n", encoding="utf-8")

    def ppos(where: str, *args: str) -> tuple[int, str]:
        code = main(["--data-dir", str(tmp_path / where), "vault", *args])
        said = capsys.readouterr()
        assert "remote-7f3a" not in said.out + said.err and PASS not in said.out + said.err
        return code, said.out + said.err

    from ppos.bootstrap import build_container
    from ppos.infrastructure.config import Settings

    for where in ("a", "b"):
        (tmp_path / where).mkdir()
    build_container(Settings(local_data_dir=tmp_path / "a")).secrets_vault.create(PASS)
    use = ("--address", str(repo), "--passphrase-file", str(secret))
    assert ppos("a", "sync", "status") == (0, ppos("a", "sync", "status")[1])
    assert ppos("a", "sync")[0] == 1  # not set up
    code, said = ppos("a", "sync", "setup", *use)
    assert code == 1 and WARNINGS[0] in said and commits(repo) == 0  # nobody confirmed
    assert ppos("a", "sync", "setup", *use, "--yes")[0] == 0 and commits(repo) == 1
    assert ppos("b", "start-from", *use, "--yes")[0] == 0
    assert (tmp_path / "b" / "vault" / "vault.age").read_bytes() == blob_of(repo)
    assert ppos("b", "sync")[0] == 0
    assert ppos("b", "check-sheet", *use[2:])[0] == 0
    assert ppos("b", "sync", "pause")[0] == 0 and ppos("b", "sync")[0] == 1
    assert ppos("b", "sync", "resume")[0] == 0
    code, said = ppos("b", "sync", "disconnect")
    assert code == 0 and "Nothing was deleted" in said
