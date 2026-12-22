"""The way back into the vault through the API (docs/specs/vault.md, 14). Everything is made up."""

from __future__ import annotations

import json
import logging
import sqlite3
from typing import Any

import pytest

from ppos.infrastructure.backup import create_backup, export_json
from tests.api.test_secrets_vault_api import Page, app, page  # noqa: F401 - fixtures
from tests.vaultkit import OTHER, PASS, WAY_BACK

ANSWERS = [q["answer"] for q in WAY_BACK["questions"]]
SECRETS = (PASS, OTHER, WAY_BACK["email"], *ANSWERS)


def turn_on(p: Page) -> str:
    r = p.post("/recovery/begin", {"passphrase": PASS, **WAY_BACK})
    assert r.status_code == 200 and r.json()["waiting"] and r.json()["state"] == "off"
    done = p.post("/recovery/confirm", {"code": r.json()["code"]})
    assert done.status_code == 200 and done.json()["state"] == "on"
    return str(r.json()["code"])


def resetting(code: str, **more: Any) -> dict[str, Any]:
    return {"code": code, "answers": ANSWERS, "new_passphrase": OTHER, **more}


def test_from_set_up_to_a_reset_without_a_trace(
    app: Any,  # noqa: F811
    page: Page,  # noqa: F811
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    assert page.get("/status").json()["recovery"] is False
    assert page.get("/recovery/questions").json()["available"] is False
    code = turn_on(page)
    shown = page.get("/recovery").json()
    assert shown["email"] == WAY_BACK["email"] and shown["email_hint"] == "s…@p…"
    page.post("/lock")

    out = Page(app)  # another paired window, without a session
    assert out.get("/recovery").status_code == 423
    assert out.get("/status").json()["recovery"] is True
    asked = out.get("/recovery/questions").json()
    assert asked["questions"] == [q["question"] for q in WAY_BACK["questions"]]
    assert WAY_BACK["email"] not in json.dumps(asked) and not asked["from_elsewhere"]
    words = out.post("/create", {"suggest": True})  # for the new passphrase; makes nothing
    assert words.status_code == 200 and list(words.json()) == ["suggested"]

    typo = out.post("/recovery/reset", resetting(code[:-1]))
    assert (typo.status_code, typo.json()["error"]) == (422, "RecoveryCodeError")
    bad = [ANSWERS[0], ANSWERS[1], "15 buttons"]
    wrong = out.post("/recovery/reset", resetting(code, answers=bad))
    assert (wrong.status_code, wrong.json()["error"]) == (422, "WrongRecoveryError")
    weak = out.post("/recovery/reset", resetting(code, new_passphrase="short"))
    assert weak.json()["error"] == "ValidationError"
    form = out.post("/recovery/reset", {**resetting(code), "answers": ANSWERS[:2]})
    assert form.json()["error"] == "InvalidRequest"
    done = out.post("/recovery/reset", resetting(code))
    assert done.status_code == 200 and done.json()["reset"] and done.json()["this_window"]
    fresh = done.json()["code"]
    out.http.headers["X-PPOS-Vault"] = done.json()["session"]
    assert page.get("/entries").status_code == 423
    assert out.post("/recovery/confirm", {"code": fresh}).json()["state"] == "on"

    for r in (typo, wrong, weak, form, out.get("/recovery/questions")):
        assert not any(s in r.text for s in (*SECRETS, code, fresh)), r.request.url
    settings = app.state.container.settings
    export_json(settings)
    create_backup(settings)
    conn = sqlite3.connect(settings.db_path)
    dump = "\n".join(conn.iterdump())
    query = "SELECT DISTINCT action, entity_id, details FROM audit_log WHERE entity_type = ?"
    noted = set(conn.execute(query, ("secrets_vault",)))
    conn.close()
    assert noted == {(w, "", "{}") for w in ("unlocked", "locked", "changed", "recovered")}
    texts = [dump]
    for record in caplog.records:
        if record.name.split(".")[0] not in ("httpx", "httpcore"):  # the test's own client
            texts.append(str(record.__dict__) + record.getMessage())
    questions = [q["question"] for q in WAY_BACK["questions"]]
    for secret in (*SECRETS, code, fresh, *questions):
        assert not any(secret in text for text in texts)
        if secret in questions:
            continue  # readable next to the vault, as the spec says
        for path in settings.local_data_dir.rglob("*"):
            assert not path.is_file() or secret.encode() not in path.read_bytes(), path


def test_off_and_a_code_after_the_lock(page: Page) -> None:  # noqa: F811
    turn_on(page)
    code = page.post("/recovery/begin", {"passphrase": PASS, **WAY_BACK}).json()["code"]
    page.post("/lock")
    page.open()
    late = page.post("/recovery/confirm", {"code": code})
    assert (late.status_code, late.json()["error"]) == (409, "ConflictError")
    renewed = page.post("/recovery/begin", {"passphrase": PASS, **WAY_BACK}).json()["code"]
    done = page.post("/recovery/confirm", {"code": renewed, "new_passphrase": OTHER}).json()
    assert done["passphrase_changed"] and done["old_code_opens"] == "older"
    assert page.get("/recovery").status_code == 423
    page.http.headers["X-PPOS-Vault"] = done["session"]
    assert page.get("/recovery").json()["state"] == "on"
    off = page.post("/recovery/off", {"passphrase": OTHER}).json()
    assert (off["state"], off["old_code_opens"], off["session"]) == ("off", "current", None)
    page.post("/lock")
    assert page.post("/recovery/reset", resetting(code)).status_code == 409


def test_refusals_at_set_up_do_not_repeat_what_was_typed(page: Page) -> None:  # noqa: F811
    asked = [*WAY_BACK["questions"][:2], {"question": "Colour of the tin?", "answer": "the tin"}]
    r = page.post(
        "/recovery/begin", {"passphrase": PASS, "email": "a@b.example", "questions": asked}
    )
    assert r.status_code == 422 and "answer 3" in r.json()["detail"] and "the tin" not in r.text
    r = page.post("/recovery/begin", {**WAY_BACK, "passphrase": OTHER})
    assert (r.status_code, r.json()["error"]) == (422, "WrongPassphraseError")
