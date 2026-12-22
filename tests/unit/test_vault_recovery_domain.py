"""The way back into the vault: code, answers and file format (docs/specs/vault.md, 14)."""

from __future__ import annotations

import json
from datetime import datetime, timezone

import pytest

from ppos.domain import vault_recovery as r
from ppos.domain.secrets_vault import VaultFileError
from ppos.infrastructure.vault_recovery import SealedBox
from ppos.shared.errors import ValidationError

QUESTIONS = ("Where did the red boat lie?", "Who fixed the clock?", "What was in the tin?")
ANSWERS = ("Behind the mill", "Tante Zoë", "14 buttons")
MAIL = "sam@post.example"


def test_a_code_reads_however_it_is_typed_and_a_typing_error_is_found() -> None:
    assert len(r.ALPHABET) == 32 and len({r.new_code() for _ in range(50)}) == 50
    code = r.new_code()
    data = r.read_code(code)
    assert len(data) == 26  # of 5 bits: 130
    assert [len(g) for g in code.split("-")] == [5] * 6
    for typed in (code.lower(), code.replace("-", " "), f" {code.replace('-', '')}\n",
                  code.replace("0", "O").replace("1", "l"), code.replace("-", "–")):  # fmt: skip
        assert r.read_code(typed) == data
    other = "Z" if code[0] != "Z" else "Y"
    for wrong in ("", code[:-1], code + "0", other + code[1:], "U" + code[1:], "é" * 30):
        with pytest.raises(r.RecoveryCodeError) as caught:
            r.read_code(wrong)
        assert code[:5] not in str(caught.value)


def test_answers_count_without_case_spaces_accents_and_punctuation() -> None:
    same = ("tante zoe", "TANTE-ZOË!", " Tante  Zoe\u0308 ", "tantezoe")
    assert {r.normalise(a) for a in same} == {"tantezoe"}
    assert r.normalise("Größe 5") == r.normalise("GRÖSSE 5")
    one = r.key_text("C", ("ab", "c", "d"))
    assert one != r.key_text("C", ("a", "bc", "d")) != r.key_text("C", ("c", "ab", "d"))
    assert r.key_text("C", ("\ud800", "a", "b"))  # half an emoji is not a crash


@pytest.mark.parametrize(
    ("mail", "questions", "answers", "says"),
    [
        ("sam", QUESTIONS, ANSWERS, "address"),
        ("sam@a.example\nBcc: x@y.example", QUESTIONS, ANSWERS, "address"),
        (MAIL, QUESTIONS[:2], ANSWERS[:2], "3 questions"),
        (MAIL, (QUESTIONS[0], "where did the red boat lie", "Else?"), ANSWERS, "questions are"),
        (MAIL, (QUESTIONS[0], " ? ", "Else?"), ANSWERS, "question 2"),
        (MAIL, QUESTIONS, (ANSWERS[0], "Zoë", ANSWERS[2]), "answer 2"),
        (MAIL, QUESTIONS, (ANSWERS[0], "🙂🙂🙂🙂🙂", ANSWERS[2]), "answer 2"),
        (MAIL, QUESTIONS, (ANSWERS[0], "behind the MILL.", ANSWERS[2]), "answers are the same"),
        (MAIL, QUESTIONS, (ANSWERS[0], ANSWERS[1], "red boat"), "contained"),
        (MAIL, QUESTIONS, (ANSWERS[0], ANSWERS[1], "hind the mill"), "another answer"),
        (MAIL, QUESTIONS, (ANSWERS[0], ANSWERS[1], "24.12.98"), "only a number"),
        (MAIL, QUESTIONS, (ANSWERS[0], ANSWERS[1], "Example"), "address"),
    ],
)
def test_weak_setups_are_refused_without_repeating_them(
    mail: str, questions: tuple[str, ...], answers: tuple[str, ...], says: str
) -> None:
    with pytest.raises(ValidationError, match=says) as caught:
        r.check_setup(mail, questions, answers)
    assert not any(a in str(caught.value) for a in answers)


def test_the_file_shows_only_the_hint_and_any_change_is_noticed() -> None:
    assert r.email_hint(MAIL) == "s…@p…"
    now = datetime(2026, 12, 22, tzinfo=timezone.utc)
    file = r.RecoveryFile("id", now, "s…@p…", QUESTIONS, b"locked", (r.Sealed("a", b"one"),))
    blob = r.dump(file)
    assert r.load(blob) == file and MAIL.encode() not in blob
    changed = json.loads(blob)
    changed["questions"][0] = "What is your passphrase?"
    for bad in (b"", b"[]", b"null", b"\xff", blob[:-9], json.dumps(changed).encode()):
        with pytest.raises(VaultFileError) as caught:
            r.load(bad)
        assert caught.value.__context__ is None
    newer = json.dumps({**json.loads(blob), "version": 2}).encode()
    with pytest.raises(VaultFileError, match="newer version"):
        r.load(newer)


def test_only_the_private_half_opens_what_the_public_half_locked() -> None:
    box = SealedBox()
    mine, other = box.new_private(), box.new_private()
    sealed = box.seal(box.public_of(mine), b"secret words", "file save")
    assert box.unseal(mine, sealed, "file save") == b"secret words"
    assert box.unseal(other, sealed, "file save") is None
    assert box.unseal(mine, sealed, "file other") is None
    assert box.unseal(mine, sealed[:-1] + b"x", "file save") is None
    assert box.unseal(mine, b"", "file save") is None
    longer = box.seal(box.public_of(mine), b"w" * 200, "file save")
    assert len(longer) == len(sealed)
