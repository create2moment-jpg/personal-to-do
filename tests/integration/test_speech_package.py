"""The engine's package (B-178): no part of the app's dependencies, added on request only. pip is a
stand-in here."""

from __future__ import annotations

import importlib
import re
import subprocess
import sys
import sysconfig
from pathlib import Path
from typing import Any

import pytest

from ppos.infrastructure.config import REPO_ROOT
from ppos.infrastructure.speech import engine_package, fetch, installed
from ppos.shared.errors import ValidationError


class Cancelled(BaseException):
    pass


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
    monkeypatch.setattr(engine_package, "_clear", lambda: None)  # never this computer's own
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


def test_a_package_that_does_not_start_is_removed(
    pip: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    cleared: list[int] = []
    monkeypatch.setattr(engine_package, "_clear", lambda: cleared.append(len(pip["asked"])))
    pip["loads"] = False
    with pytest.raises(ValidationError, match="no ready-made package"):
        engine_package.install(lambda: None)
    assert cleared == [0, 1]  # what was there before, and what did not start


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


VERSION = "2.0.4"


@pytest.fixture
def site(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A site-packages of its own: nothing of the computer's sherpa-onnx is seen."""
    folder = tmp_path / "site"
    folder.mkdir()
    monkeypatch.setattr(sys, "path", [str(folder)])
    monkeypatch.delitem(sys.modules, "sherpa_onnx", raising=False)
    monkeypatch.setattr(sysconfig, "get_path", lambda *_: str(folder))
    importlib.invalidate_caches()
    return folder


def put(site: Path, version: str = VERSION, init: str = "OfflineRecognizer = 1\n") -> None:
    """What pip leaves of the two packages."""
    for name, files in (
        ("sherpa_onnx", {"sherpa_onnx/__init__.py": init}),
        ("sherpa_onnx_core", {"sherpa_onnx/lib/core.so": "x"}),
    ):
        info = f"{name}-{version}.dist-info"
        files[f"{info}/METADATA"] = f"Name: {name.replace('_', '-')}\nVersion: {version}\n"
        files[f"{info}/RECORD"] = "".join(f"{f},,\n" for f in [*files, f"{info}/RECORD"])
        for path, text in files.items():
            (site / path).parent.mkdir(parents=True, exist_ok=True)
            (site / path).write_text(text)
    importlib.invalidate_caches()


def test_a_whole_package_of_the_pinned_version_is_present(site: Path) -> None:
    put(site)
    assert engine_package.present()


@pytest.mark.parametrize(
    "harm",
    [
        "sherpa_onnx/__init__.py",
        "sherpa_onnx/lib/core.so",
        f"sherpa_onnx-{VERSION}.dist-info/RECORD",
        f"sherpa_onnx_core-{VERSION}.dist-info/METADATA",
    ],
)
def test_half_a_package_is_not_present(site: Path, harm: str) -> None:
    put(site)
    (site / harm).unlink()
    importlib.invalidate_caches()
    assert not engine_package.present()


def test_an_older_package_is_not_present(site: Path) -> None:
    put(site, "2.0.3")
    assert not engine_package.present()


@pytest.mark.parametrize("end", [Cancelled(), ValidationError("took too long"), None])
def test_a_set_up_that_does_not_finish_leaves_nothing(
    site: Path, monkeypatch: pytest.MonkeyPatch, end: BaseException | None
) -> None:
    def half(args: list[str], stopping: Any) -> tuple[int, str]:
        if args[0] != "install":
            return 0, ""
        put(site)
        (site / "sherpa_onnx" / "__init__.py").unlink()
        if end:
            raise end
        return 1, "ERROR: broken off"

    monkeypatch.setattr(engine_package, "_pip", half)
    monkeypatch.setattr(engine_package, "can_install", lambda: True)
    with pytest.raises((Cancelled, ValidationError)):
        engine_package.install(lambda: None)
    assert list(site.iterdir()) == []


@pytest.mark.parametrize("left", ["half", "older half", "does not start"])
def test_a_new_set_up_over_a_broken_one_installs_again(
    site: Path, monkeypatch: pytest.MonkeyPatch, left: str
) -> None:
    put(site, "2.0.3" if left == "older half" else VERSION)
    if left != "does not start":
        (site / "sherpa_onnx" / "__init__.py").unlink()
    loads = iter([False, True] if left == "does not start" else [True])

    ran: list[str] = []

    def pip_(args: list[str], stopping: Any) -> tuple[int, str]:
        ran.append(args[0])
        assert list(site.iterdir()) == []  # nothing half is left for pip to call installed
        put(site)
        return 0, ""

    monkeypatch.setattr(engine_package, "_pip", pip_)
    monkeypatch.setattr(engine_package, "can_install", lambda: True)
    monkeypatch.setattr(engine_package, "_loads", lambda: next(loads))
    engine_package.install(lambda: None)
    assert ran == ["install"]
    assert engine_package.present()


def test_loading_means_the_recogniser_is_there(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "sherpa_onnx").mkdir()
    monkeypatch.setenv("PYTHONPATH", str(tmp_path))
    (tmp_path / "sherpa_onnx" / "__init__.py").write_text("")
    assert not engine_package._loads()  # it imports, and is of no use
    (tmp_path / "sherpa_onnx" / "__init__.py").write_text("OfflineRecognizer = 1\n")
    assert engine_package._loads()


@pytest.mark.parametrize("record", [b"\xff\xfe\x00", b"a" * 200_000 + b",,\n", b"\n\n"])
def test_a_damaged_list_is_a_broken_package_not_an_error(site: Path, record: bytes) -> None:
    put(site)
    (site / f"sherpa_onnx-{VERSION}.dist-info" / "RECORD").write_bytes(record)
    assert not engine_package.present()


def test_clearing_takes_only_the_two_packages(site: Path) -> None:
    put(site)
    others = ["sherpa_onnx_bin", f"sherpa_onnx_bin-{VERSION}.dist-info", "~herpa_other"]
    for name in others:
        (site / name).mkdir()
    engine_package._clear()
    assert sorted(p.name for p in site.iterdir()) == sorted(others)
