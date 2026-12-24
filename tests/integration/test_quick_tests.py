"""What tests/conftest.py replaces to be quick changes nothing that a test could miss."""

from __future__ import annotations

import ast
import importlib.util
import json
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

from ppos import bootstrap
from ppos.infrastructure import kdf, migrations
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos.infrastructure.db import connect
from ppos_api.main import create_app
from tests import conftest

ROOT = Path(__file__).parents[2]
_spec = importlib.util.spec_from_file_location("run_tests", ROOT / "scripts" / "run_tests.py")
assert _spec and _spec.loader
run_tests = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(run_tests)

# OWASP's minimum for Argon2id is 19 MiB with 2 passes; the app asks for much more (ADR-0006)
STRONG_KIB = 128 * 1024


def _dump(conn: sqlite3.Connection) -> list[str]:
    """Everything in the database except when each migration ran."""
    conn.execute("UPDATE schema_migrations SET applied_at = ''")
    return list(conn.iterdump())


def test_a_copied_database_is_the_same_as_a_migrated_one(tmp_path: Path) -> None:
    copied, migrated = connect(tmp_path / "copied.db"), connect(tmp_path / "migrated.db")
    try:
        ran = conftest.prepare_database(copied, DEFAULT_MIGRATIONS_DIR, False)
        assert ran == conftest.real_prepare_database(migrated, DEFAULT_MIGRATIONS_DIR, False)
        assert ran == [m.version for m in migrations.discover(DEFAULT_MIGRATIONS_DIR)]
        for made in (copied, migrated):  # the one value that is the moment the database was made
            assert made.execute("SELECT count(at) FROM recorded_since").fetchone()[0] == 1
            made.execute("UPDATE recorded_since SET at = 'then'")
        assert _dump(copied) == _dump(migrated)
        for pragma in ("journal_mode", "page_size", "auto_vacuum", "encoding", "user_version"):
            ask = f"PRAGMA {pragma}"
            assert copied.execute(ask).fetchone()[0] == migrated.execute(ask).fetchone()[0], pragma
        assert copied.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        # nothing is left to do, and it is never copied over a database that holds something
        assert conftest.prepare_database(copied, DEFAULT_MIGRATIONS_DIR, False) == []
    finally:
        copied.close()
        migrated.close()


def test_a_first_start_really_migrates(
    settings: Settings, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(bootstrap, "prepare_database", conftest.real_prepare_database)
    create_app(settings)
    conn = connect(settings.db_path)
    assert migrations.current_version(conn) == conftest.latest_schema_version()
    conn.close()


def test_the_app_itself_always_uses_strong_keys(tmp_path: Path) -> None:
    """A process without the test helpers, whatever its environment and settings file say."""
    env_file = tmp_path / ".env"
    names = ["MEMORY_KIB", "LOCK_KDF", "BACKUP_KDF", "KDF", "CHEAP_KEYS", "TESTING"]
    env = {f"{p}{n}": "1024" for n in names for p in ("", "PPOS_")}
    env_file.write_text("".join(f"{k}={v}\n" for k, v in env.items()), encoding="utf-8")
    code = (
        "import json, ppos_api.main, ppos.cli\n"
        "from ppos.infrastructure import kdf, lock_crypto, backup_crypto\n"
        "print(json.dumps([kdf.LOCK_KDF, lock_crypto.AesGcmLockCrypto().default_kdf(),"
        " backup_crypto.BACKUP_KDF]))"
    )
    path = f"{ROOT / 'packages'}{';' if sys.platform == 'win32' else ':'}{ROOT / 'apps' / 'api'}"
    out = subprocess.run(
        [sys.executable, "-c", code],
        env={
            **env,
            "PPOS_ENV_FILE": str(env_file),
            "PYTHONPATH": path,
            "SYSTEMROOT": "C:\\Windows",
        },
        capture_output=True,
        text=True,
        check=True,
    )
    costs = json.loads(out.stdout)
    assert len(costs) == 3
    for cost in costs:
        assert cost["alg"] == "argon2id" and cost["memory_kib"] >= STRONG_KIB
        assert cost["iterations"] >= 3


def test_no_code_of_the_app_changes_the_cost_of_keys() -> None:
    """The two settings are written once, as plain numbers, and nothing assigns to them."""
    for file in [f for d in ("packages", "apps/api") for f in (ROOT / d).rglob("*.py")]:
        for node in ast.walk(ast.parse(file.read_text(encoding="utf-8"))):
            targets = getattr(node, "targets", None) or [getattr(node, "target", None)]
            for target in targets:
                if not isinstance(node, ast.Assign | ast.AnnAssign | ast.AugAssign):
                    continue
                if "_KDF" in ast.unparse(target):
                    assert file.name == "kdf.py" and isinstance(node, ast.AnnAssign), file
                    assert not any(isinstance(n, ast.Call) for n in ast.walk(node)), file


def test_the_real_cost_is_paid_where_it_is_the_point() -> None:
    assert kdf.LOCK_KDF["memory_kib"] >= STRONG_KIB  # this file is on the list
    assert kdf.BACKUP_KDF["memory_kib"] >= STRONG_KIB
    names = {f.name for f in (ROOT / "tests").rglob("test_*.py")}
    assert names >= conftest.REAL_KEY_COST  # a renamed file must stay on it


def test_the_parts_of_the_suite_hold_every_file_once() -> None:
    files = ["a"] * 9 + ["b"] * 5 + ["c"] * 4 + ["d"]
    where = conftest.parts(files, 2)
    assert set(where) == {"a", "b", "c", "d"} and set(where.values()) == {0, 1}
    assert where == conftest.parts(files[::-1], 2)  # every process comes to the same answer
    assert [sum(where[f] == i for f in files) for i in (0, 1)] == [10, 9]
    assert set(conftest.parts(["a"], 3).values()) == {0}  # fewer files than processes


def test_a_test_that_was_left_out_or_ran_twice_is_noticed() -> None:
    both = ["t1", "t2"]
    good = [{"collected": both, "ran": ["t1"]}, {"collected": both, "ran": ["t2"]}]
    assert run_tests.problems(good) == []
    assert "did not run" in run_tests.problems([good[0], {"collected": both, "ran": []}])[0]
    twice = run_tests.problems([good[0], good[1], good[1]])
    assert len(twice) == 1 and "more than once" in twice[0]
    assert "same tests" in run_tests.problems([good[0], {"collected": ["t2"], "ran": ["t2"]}])[0]
    assert run_tests.problems([{"collected": [], "ran": []}]) == ["no tests found"]
