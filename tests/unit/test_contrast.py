"""The text colour tokens keep WCAG AA contrast (4.5:1) in every theme."""

import importlib.util
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "check_contrast.py"


def test_text_tokens_meet_aa(capsys: pytest.CaptureFixture[str]) -> None:
    spec = importlib.util.spec_from_file_location("check_contrast", SCRIPT)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    assert mod.main() == 0, capsys.readouterr().out


def _module():  # type: ignore[no-untyped-def]
    spec = importlib.util.spec_from_file_location("check_contrast", SCRIPT)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_semantic_text_colours_and_rendered_pairs_are_checked(
    capsys: pytest.CaptureFixture[str],
) -> None:
    assert _module().main() == 0
    out = capsys.readouterr().out
    for hue in ("red", "orange", "yellow", "green", "blue"):
        assert f"{hue}-text (chips, flags, icons)" in out
    assert "keyboard hint" in out and "avatar initials" in out


def test_a_pale_chip_colour_fails(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    mod = _module()
    css = mod.CSS.read_text(encoding="utf-8").replace(
        "--orange-text: #955315", "--orange-text: #db7a1f"
    )
    pale = tmp_path / "styles.css"
    pale.write_text(css, encoding="utf-8")
    mod.CSS = pale
    assert mod.main() == 1
    assert "orange-text (chips, flags, icons)" in capsys.readouterr().out
