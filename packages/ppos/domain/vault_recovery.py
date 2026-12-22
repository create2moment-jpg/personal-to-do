"""The way back into the vault: a recovery code and three answers (docs/specs/vault.md, section 14).

Pure rules and the format of the file next to the vault. Code, answers and address are left out of
every ``repr``, and no error repeats what was typed.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import re
import secrets
import unicodedata
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any

from ppos.domain.secrets_vault import RecoveryNote, VaultFileError
from ppos.shared.errors import ConflictError, ValidationError

FORMAT = "ppos-vault-recovery"
VERSION = 1
QUESTIONS = 3
MIN_ANSWER = 4  # letters and digits that count
MIN_DIGITS = 8  # for an answer of digits only: a year or a PIN is tried in no time
MAX_TEXT = 200
MAX_EMAIL = 254

ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"  # no I, L, O and U
_RANDOM, _CHECK, _GROUP = 26, 4, 5  # characters of 5 bits: 130 random, 20 to find typing errors
_LOOK_ALIKES = str.maketrans("OIL", "011")
_SEPARATORS = re.compile(r"[\s\-\u2010-\u2015\u2212]+")
_EMAIL = re.compile(r"[^@\s,;:<>()\[\]\"\\]+@[^@\s,;:<>()\[\]\"\\]+")


class RecoveryCodeError(ValidationError):
    """Not a complete code: found without any secret, so it says nothing about the right one."""


class WrongRecoveryError(ValidationError):
    """Code or answers are wrong. Never says which."""

    def __init__(self) -> None:
        super().__init__("the code and the answers together do not open the vault: check all of it")


class RecoveryOutdatedError(ConflictError):
    """Code and answers are right, but the passphrase they give is not the vault's (any more)."""


# ------------------------------------------------------------------------- the code
def _checksum(data: str) -> str:
    number = int.from_bytes(
        hashlib.sha256(b"ppos recovery code " + data.encode()).digest()[:3], "big"
    )
    return "".join(ALPHABET[(number >> shift) & 31] for shift in (19, 14, 9, 4))


def new_code() -> str:
    data = "".join(secrets.choice(ALPHABET) for _ in range(_RANDOM))
    whole = data + _checksum(data)
    return "-".join(whole[i : i + _GROUP] for i in range(0, len(whole), _GROUP))


def read_code(typed: str) -> str:
    """The random part, however it was typed."""
    text = _SEPARATORS.sub("", typed).upper().translate(_LOOK_ALIKES)
    data, check = text[:_RANDOM], text[_RANDOM:]
    if len(text) != _RANDOM + _CHECK or not set(text) <= set(ALPHABET) or _checksum(data) != check:
        raise RecoveryCodeError("this code is not complete or has a typing error")
    return data


# ---------------------------------------------------------------------- the answers
def normalise(text: str) -> str:
    """Only letters and digits, without case and accents."""
    plain = unicodedata.normalize("NFKD", unicodedata.normalize("NFKD", text).casefold())
    return "".join(ch for ch in plain if ch.isalnum())


def key_text(code: str, answers: tuple[str, ...]) -> bytes:
    """What locks the private half: code (``read_code``) and all answers, as one passphrase."""
    return json.dumps([FORMAT, code, *(normalise(a) for a in answers)]).encode("ascii")


@dataclass(frozen=True)
class Setup:
    email: str = field(repr=False)
    questions: tuple[str, ...]
    answers: tuple[str, ...] = field(repr=False)


def check_setup(email: str, questions: tuple[str, ...], answers: tuple[str, ...]) -> Setup:
    email = email.strip()
    if len(email) > MAX_EMAIL or not _EMAIL.fullmatch(email) or not email.isprintable():
        raise ValidationError("that is not a complete e-mail address")
    if len(questions) != QUESTIONS or len(answers) != QUESTIONS:
        raise ValidationError(f"write {QUESTIONS} questions with an answer each")
    questions = tuple(q.strip() for q in questions)
    for i, question in enumerate(questions, 1):
        if not normalise(question):
            raise ValidationError(f"question {i} is empty")
        if len(question) > MAX_TEXT or not question.isprintable():
            raise ValidationError(f"question {i} is too long or has characters that cannot be used")
    asked, given = [normalise(q) for q in questions], [normalise(a) for a in answers]
    if len(set(asked)) < QUESTIONS:
        raise ValidationError("two questions are the same")
    for i, answer in enumerate(given, 1):
        if len(answer) < MIN_ANSWER:
            raise ValidationError(f"answer {i} needs at least {MIN_ANSWER} letters or digits")
        if len(answer) < MIN_DIGITS and all(ch.isnumeric() for ch in answer):
            raise ValidationError(
                f"answer {i} is only a number: use {MIN_DIGITS} digits or more, or a full sentence"
            )
        if len(answers[i - 1]) > MAX_TEXT:
            raise ValidationError(f"answer {i} is too long")
        if any(answer in question for question in asked):
            raise ValidationError(f"answer {i} is contained in a question: anybody could read it")
        if answer in normalise(email):
            raise ValidationError(f"answer {i} is part of the e-mail address: choose another one")
    if len(set(given)) < QUESTIONS:
        raise ValidationError("two answers are the same")
    for i, answer in enumerate(given, 1):
        if sum(answer in other for other in given) > 1:  # itself is one of them
            raise ValidationError(f"answer {i} is contained in another answer")
    return Setup(email, questions, answers)


def email_hint(email: str) -> str:
    name, _, domain = email.partition("@")
    return f"{name[:1]}…@{domain[:1]}…"


# ------------------------------------------------------------------------- the file
@dataclass(frozen=True)
class Sealed:
    """One passphrase, locked with the public half."""

    id: str
    data: bytes = field(repr=False)


@dataclass(frozen=True)
class RecoveryFile:
    id: str
    made_at: datetime
    hint: str
    questions: tuple[str, ...]
    locked: bytes = field(repr=False)  # the private half: an age file
    sealed: tuple[Sealed, ...] = ()  # the current passphrase and the one before

    @property
    def check(self) -> str:
        """Everything that stays the same at a new passphrase: the vault remembers it."""
        return _sum(_fixed(self))

    def fits(self, note: RecoveryNote | None) -> bool:
        return note is not None and (note.id, note.check) == (self.id, self.check)

    def with_passphrase(self, new: Sealed, keep: str | None = None) -> RecoveryFile:
        """``keep``: the locked passphrase that must stay (else the newest)."""
        before = [s for s in self.sealed if s.id == keep] or list(self.sealed)
        return replace(self, sealed=(new, *before[:1]))


def _fixed(file: RecoveryFile) -> dict[str, Any]:
    return {
        "format": FORMAT, "version": VERSION, "id": file.id, "made_at": file.made_at.isoformat(),
        "email_hint": file.hint, "questions": list(file.questions), "private": _b64(file.locked),
    }  # fmt: skip


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _sum(data: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def dump(file: RecoveryFile) -> bytes:
    data = {
        **_fixed(file),
        "passphrases": [{"id": s.id, "data": _b64(s.data)} for s in file.sealed],
    }
    return json.dumps({**data, "sha256": _sum(data)}, ensure_ascii=False, indent=1).encode()


def load(blob: bytes) -> RecoveryFile:
    problem = "the recovery file is damaged: the code cannot be used on this computer"
    try:
        data = json.loads(blob)
        if data["format"] == FORMAT and data["version"] == VERSION:
            total = data.pop("sha256")
            file = RecoveryFile(
                str(data["id"]),
                datetime.fromisoformat(data["made_at"]),
                str(data["email_hint"]),
                tuple(str(q) for q in data["questions"]),
                base64.b64decode(data["private"], validate=True),
                tuple(
                    Sealed(str(s["id"]), base64.b64decode(s["data"], validate=True))
                    for s in data["passphrases"]
                ),
            )
            if total == _sum(data) and len(file.questions) == QUESTIONS and file.sealed:
                return file
        elif data["format"] == FORMAT:
            problem = "the recovery file was written by a newer version of the app: update the app"
    except (ValueError, TypeError, KeyError, AttributeError, RecursionError, binascii.Error):
        pass  # raised below, outside the handler: a JSON error carries the whole text
    raise VaultFileError(problem)


def dump_private(recovery_id: str, private: bytes) -> bytes:
    return json.dumps({"format": FORMAT, "id": recovery_id, "private": _b64(private)}).encode()


def load_private(payload: bytes, recovery_id: str) -> bytes:
    try:
        data = json.loads(payload)
        if data["format"] == FORMAT and data["id"] == recovery_id:
            return base64.b64decode(data["private"], validate=True)
    except (ValueError, TypeError, KeyError):
        pass
    raise VaultFileError("the recovery file opened, but its content is not in a known form")
