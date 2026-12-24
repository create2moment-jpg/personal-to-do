"""The engine's package (B-178): no part of the app's dependencies, added on request only. pip is a
stand-in here."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path
from typing import Any

import pytest

from ppos.infrastructure.config import REPO_ROOT
from ppos.infrastructure.speech import engine_package, fetch, installed
from ppos.shared.errors import ValidationError


def test_an_installation_or_update_never_needs_it() -> None:
    for name in ("pyproject.toml", "requirements.lock", "requirements-dev.lock"):
        assert "sherpa-onnx" not in (REPO_ROOT / name).read_text(encoding="utf-8"), name
    pinned = engine_package.REQUIREMENTS.read_text(encoding="utf-8")
    assert re.findall(r"^(\S+)==", pinned, re.M) == ["sherpa-onnx", "sherpa-onnx-core"]
    assert pinned.count("--hash=sha256:") > 20


@pytest.fixture
def pip(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    says: dict[str, Any] = {"code": 0, "out": "", "asked": [], "present": False, "loads": True}

    def run(args: list[str], stopping: Any) -> tuple[int, str]:
        says["asked"].append(args)
        return says["code"], says["out"]

    monkeypatch.setattr(engine_package, "_pip", run)
    monkeypatch.setattr(engine_package, "present", lambda: says["present"])
    monkeypatch.setattr(engine_package, "can_install", lambda: True)
    monkeypatch.setattr(engine_package, "_loads", lambda: says["loads"])
    return says


def test_hashes_no_compiling_and_nothing_else_touched(pip: dict[str, Any]) -> None:
    engine_package.install(lambda: None)
    (args,) = pip["asked"]
    for flag in ("--require-hashes", "--only-binary", "--no-deps"):
        assert flag in args
    pip["present"] = True
    engine_package.install(lambda: None)
    assert len(pip["asked"]) == 1


def test_no_package_for_this_computer_is_said(pip: dict[str, Any]) -> None:
    pip["code"], pip["out"] = 1, "ERROR: No matching distribution found for sherpa-onnx==2.0.4"
    with pytest.raises(ValidationError, match="no ready-made package"):
        engine_package.install(lambda: None)


def test_a_package_that_does_not_start_is_removed(pip: dict[str, Any]) -> None:
    pip["loads"] = False
    with pytest.raises(ValidationError, match="no ready-made package"):
        engine_package.install(lambda: None)
    assert pip["asked"][-1][:2] == ["uninstall", "-y"]


def test_without_the_engine_nothing_is_fetched(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, pip: dict[str, Any]
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    pip["code"] = 1
    with pytest.raises(ValidationError, match="could not be installed"):
        fetch.Installer().run()
    assert not installed() and not list(tmp_path.rglob("*.part"))


def test_pip_gets_no_secret_of_the_app(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PPOS_API_TOKEN", "x")
    monkeypatch.setenv("SOME_API_KEY", "x")
    monkeypatch.setenv("https_proxy", "http://proxy.invalid")
    seen: dict[str, str] = {}

    def popen(args: list[str], **given: Any) -> Any:
        seen.update(given["env"])
        raise OSError("not run")

    monkeypatch.setattr(subprocess, "Popen", popen)
    with pytest.raises(OSError, match="not run"):
        engine_package._pip(["install"], lambda: None)
    assert not {"PPOS_API_TOKEN", "SOME_API_KEY"} & set(seen) and "https_proxy" in seen


def test_no_connection_is_not_called_a_missing_package(pip: dict[str, Any]) -> None:
    pip["code"] = 1
    pip["out"] = "WARNING: Retrying ... NewConnectionError\nERROR: No matching distribution"
    with pytest.raises(ValidationError, match="no connection"):
        engine_package.install(lambda: None)


def test_wheels_beside_the_model_are_used_without_internet(
    tmp_path: Path, pip: dict[str, Any]
) -> None:
    engine_package.install(lambda: None, tmp_path)
    assert "--no-index" not in pip["asked"][-1]
    (tmp_path / "sherpa_onnx-2.0.4-any.whl").write_bytes(b"")
    engine_package.install(lambda: None, tmp_path)
    assert "--no-index" in pip["asked"][-1]
