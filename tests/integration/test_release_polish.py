"""Delivery details: config location, CLI errors, version, compression, CSV delimiters."""

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos import __version__
from ppos.cli import main
from ppos.domain import miro_import
from ppos.infrastructure import config
from ppos.infrastructure.config import Settings
from ppos.shared.clock import FixedClock
from ppos_api.main import create_app

ROOT = Path(__file__).resolve().parents[2]


def test_restore_reports_problems_in_one_line(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    data = str(tmp_path / "data")
    assert main(["--data-dir", data, "restore", str(tmp_path / "missing.tar.gz")]) == 1
    assert "no such backup file" in capsys.readouterr().err
    junk = tmp_path / "junk.tar.gz"
    junk.write_text("garbage", encoding="utf-8")
    assert main(["--data-dir", data, "restore", str(junk), "--force"]) == 1
    err = capsys.readouterr().err
    assert "not a usable Personal OS backup" in err and "Traceback" not in err


def test_version_has_one_source() -> None:
    web = json.loads((ROOT / "apps" / "web" / "package.json").read_text(encoding="utf-8"))
    assert web["version"] == __version__
    assert 'dynamic = ["version"]' in (ROOT / "pyproject.toml").read_text(encoding="utf-8")


def test_env_files_never_depend_on_the_working_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    (tmp_path / ".env").write_text("PPOS_PORT=1\n", encoding="utf-8")
    monkeypatch.setenv("PPOS_ENV_FILE", str(tmp_path / "extra.env"))
    files = config.env_files()
    assert tmp_path / ".env" not in files and tmp_path / "extra.env" == files[-1]
    assert config.REPO_ROOT / ".env" in files


def test_other_data_folder_warning(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from ppos.cli import announce_data_dir

    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    (tmp_path / "PersonalProductivityData" / "db").mkdir(parents=True)
    announce_data_dir(Settings(local_data_dir=tmp_path / "empty"))
    err = capsys.readouterr().err
    assert "WARNING" in err and "PersonalProductivityData" in err


def test_assets_are_compressed_and_cacheable(tmp_path: Path, clock: FixedClock) -> None:
    dist = tmp_path / "web"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<!doctype html><title>t</title>", encoding="utf-8")
    (dist / "assets" / "app-abc.js").write_text("console.log(1);\n" * 500, encoding="utf-8")
    app = create_app(
        Settings(local_data_dir=tmp_path / "data", web_dist_dir=dist, require_pairing=False), clock
    )
    c = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 1))
    r = c.get("/assets/app-abc.js", headers={"Accept-Encoding": "gzip"})
    assert r.headers["content-encoding"] == "gzip"
    assert "immutable" in r.headers["cache-control"]
    assert c.get("/").headers["cache-control"] == "no-cache"
    health = c.get("/api/health").json()
    assert health["version"] == __version__ and "Phase" not in json.dumps(health)


def test_miro_csv_with_semicolons() -> None:
    out = miro_import.from_csv(b"Sticky;Tag\nA;b\nC;d\n", "t")
    assert [i["text"] for i in out.items] == ["A\n#b", "C\n#d"]
