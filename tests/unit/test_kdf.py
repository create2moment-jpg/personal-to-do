"""Password-to-key settings: current strength, limits on what is read back, no step down."""

import pytest

from ppos.infrastructure import kdf
from ppos.shared.errors import KdfError

SALT = b"0123456789abcdef"
OLD = {"n": 2**15, "r": 8, "p": 1}
FAST = {"alg": "argon2id", "memory_kib": 64, "iterations": 1, "lanes": 1}


def test_current_settings_are_above_the_owasp_minimum_and_within_the_read_limits() -> None:
    for params in (kdf.LOCK_KDF, kdf.BACKUP_KDF):
        assert params["alg"] == "argon2id"
        assert params["memory_kib"] >= 47104 and params["iterations"] >= 1
        assert params["memory_kib"] <= kdf.MAX_MEMORY_KIB
        assert params["iterations"] <= kdf.MAX_ITERATIONS and params["lanes"] <= kdf.MAX_LANES
    assert len(kdf.derive(b"words", SALT, kdf.LOCK_KDF)) == 32


def test_argon2id_matches_the_published_reference_result() -> None:
    # `echo -n password | argon2 somesalt -id -t 2 -k 65536 -p 1 -l 32` (reference implementation)
    params = {"alg": "argon2id", "memory_kib": 65536, "iterations": 2, "lanes": 1}
    want = "09316115d5cf24ed5a15a31a3ba326e5cf32edc24702987c02b6566f61913cf7"
    assert kdf.derive(b"password", b"somesalt", params).hex() == want


@pytest.mark.parametrize(
    "bad",
    [
        {},
        {"n": 2**15, "r": 8},
        {"n": 2**15 + 1, "r": 8, "p": 1},
        {"n": 0, "r": 8, "p": 1},
        {"n": -(2**15), "r": 8, "p": 1},
        {"n": 2**30, "r": 8, "p": 1},
        {"n": 2**18, "r": 32, "p": 1},
        {"n": 2**15, "r": 8, "p": 2**29},
        {"n": 2.0**15, "r": 8, "p": 1},
        {"n": True, "r": 8, "p": 1},
        {"n": "32768", "r": 8, "p": 1},
        {"alg": "md5"},
        {"alg": None, "n": 2**15, "r": 8, "p": 1},
        {**FAST, "memory_kib": 2**32 - 1},
        {**FAST, "memory_kib": kdf.MAX_MEMORY_KIB + 1},
        {**FAST, "memory_kib": 7},
        {**FAST, "memory_kib": 8, "lanes": 2},
        {**FAST, "iterations": 0},
        {**FAST, "iterations": 2**31},
        {**FAST, "lanes": 0},
        {**FAST, "lanes": 2**24},
        {**FAST, "memory_kib": None},
    ],
)
def test_settings_outside_the_limits_are_refused_before_they_are_used(bad: dict) -> None:
    with pytest.raises(KdfError, match="damaged or not supported"):
        kdf.derive(b"words", SALT, bad)


def test_a_damaged_salt_is_refused() -> None:
    for params in (OLD, FAST):
        with pytest.raises(KdfError):
            kdf.derive(b"words", b"short", params)


def test_only_a_weaker_setting_is_replaced() -> None:
    now = kdf.LOCK_KDF
    assert kdf.is_weaker(OLD, now)
    assert kdf.is_weaker({"n": 2**20, "r": 8, "p": 1}, now)  # any scrypt: one algorithm from here
    assert not kdf.is_weaker(now, now)
    assert not kdf.is_weaker({**now, "memory_kib": now["memory_kib"] * 2}, now)
    assert not kdf.is_weaker(now, OLD)
