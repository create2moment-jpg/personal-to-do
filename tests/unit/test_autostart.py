"""Start at login: file contents are pure functions, ``systemctl`` is a fake. Nothing here touches
the real system or the real home folder."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from collections.abc import Sequence
from pathlib import Path

import pytest

from ppos.infrastructure.autostart import (
    DESKTOP_NAME,
    UNIT_NAME,
    Autostart,
    AutostartError,
    Plan,
    RunResult,
    make_plan,
    quote_desktop,
    quote_systemd,
    render_desktop_entry,
    render_systemd_unit,
)

ODD = '/tmp/my data/it\'s "odd" 100% $HOME \\ end'


class FakeSystemctl:
    def __init__(self, session: bool = True, active: bool = False) -> None:
        self.session, self.active = session, active
        self.calls: list[list[str]] = []

    def __call__(self, cmd: Sequence[str]) -> RunResult:
        self.calls.append(list(cmd))
        if cmd[:3] == ["systemctl", "--user", "show-environment"]:
            return RunResult(0 if self.session else 1)
        if "is-active" in cmd:
            return RunResult(0, "active\n" if self.active else "inactive\n")
        return RunResult(0)


def plan(tmp_path: Path, data: str | Path | None = None, port: int = 8765) -> Plan:
    repo = tmp_path / "app folder"
    repo.mkdir(exist_ok=True)
    return make_plan(
        repo_root=repo,
        data_dir=Path(data) if data else tmp_path / "Data Folder",
        port=port,
        env={},
        home=tmp_path / "home",
        python=Path(sys.executable),
    )


def service(
    tmp_path: Path, fake: FakeSystemctl, port_free: bool = True, platform: str = "linux"
) -> Autostart:
    return Autostart(
        home=tmp_path / "home",
        env={},
        runner=fake,
        port_free=lambda _p: port_free,
        platform=platform,
    )


# -- quoting ----------------------------------------------------------------------------------
def test_systemd_quoting_keeps_a_path_with_spaces_and_odd_characters_as_one_word() -> None:
    assert quote_systemd("/a b/c") == '"/a b/c"'
    assert quote_systemd('say "hi"') == '"say \\"hi\\""'
    assert quote_systemd("100%") == '"100%%"'  # a systemd specifier must not expand
    assert quote_systemd("$HOME") == '"$$HOME"'  # nor a variable
    assert quote_systemd("a\\b") == '"a\\\\b"'


def test_desktop_quoting_follows_the_two_layers_of_the_spec() -> None:
    assert quote_desktop("plain-path_1.2/x") == "plain-path_1.2/x"
    assert quote_desktop("/a b/c") == '"/a b/c"'
    assert quote_desktop("100%") == "100%%"
    assert quote_desktop('a"b') == '"a\\\\"b"'
    assert quote_desktop("a$b") == '"a\\\\$b"'
    assert quote_desktop("a\\b") == '"a\\\\\\\\b"'


def test_a_line_break_in_a_path_is_refused() -> None:
    with pytest.raises(AutostartError):
        quote_systemd("/a\nb")
    with pytest.raises(AutostartError):
        quote_desktop("/a\nb")


def test_the_unit_runs_the_same_data_folder_and_port_without_secrets(tmp_path: Path) -> None:
    p = plan(tmp_path, ODD, port=9001)
    text = render_systemd_unit(p)
    exec_line = next(line for line in text.splitlines() if line.startswith("ExecStart="))
    assert "--service" in exec_line and "--no-open" in exec_line
    assert '"9001"' in exec_line and "Restart=on-failure" in text
    assert "RestartPreventExitStatus=3" in text and "StartLimitBurst=5" in text
    assert "WantedBy=default.target" in text
    for secret in ("token", "TOKEN", "PASSWORD", "pair"):
        assert secret not in text.replace("--no-open", "")
    entry = render_desktop_entry(p)
    assert "Terminal=false" in entry and "--service" in entry and "Exec=" in entry


def test_no_auto_migrate_is_carried_into_the_unit(tmp_path: Path) -> None:
    p = make_plan(
        repo_root=tmp_path,
        data_dir=tmp_path,
        port=1,
        env={"PPOS_NO_AUTO_MIGRATE": "1"},
        home=tmp_path,
    )
    assert "Environment=PPOS_NO_AUTO_MIGRATE=1" in render_systemd_unit(p)
    assert "PPOS_NO_AUTO_MIGRATE" not in render_systemd_unit(plan(tmp_path))


@pytest.mark.skipif(not shutil.which("systemd-analyze"), reason="systemd-analyze is not installed")
def test_systemd_analyze_accepts_the_unit(tmp_path: Path) -> None:
    unit = tmp_path / UNIT_NAME
    unit.write_text(render_systemd_unit(plan(tmp_path, ODD)), encoding="utf-8")
    r = subprocess.run(
        ["systemd-analyze", "verify", "--man=no", str(unit)],
        capture_output=True,
        text=True,
        env={**os.environ, "SYSTEMD_OFFLINE": "1"},
        check=False,
    )
    assert r.returncode == 0 and r.stderr.strip() == "", r.stderr


# -- enable / disable / status -----------------------------------------------------------------
def test_enable_writes_the_unit_and_starts_it(tmp_path: Path) -> None:
    fake = FakeSystemctl()
    svc = service(tmp_path, fake)
    msgs = svc.enable(plan(tmp_path))
    unit = tmp_path / "home" / ".config" / "systemd" / "user" / UNIT_NAME
    assert unit.exists()
    assert ["systemctl", "--user", "enable", UNIT_NAME] in fake.calls
    assert ["systemctl", "--user", "start", UNIT_NAME] in fake.calls
    assert any("systemd user service" in m for m in msgs)
    assert not (tmp_path / "home" / ".config" / "autostart" / DESKTOP_NAME).exists()


def test_enable_while_the_app_already_runs_does_not_start_a_second_copy(tmp_path: Path) -> None:
    fake = FakeSystemctl()
    msgs = service(tmp_path, fake, port_free=False).enable(plan(tmp_path))
    assert ["systemctl", "--user", "start", UNIT_NAME] not in fake.calls
    assert ["systemctl", "--user", "enable", UNIT_NAME] in fake.calls
    assert any("already running" in m for m in msgs)


def test_without_a_systemd_session_it_falls_back_to_a_desktop_entry(tmp_path: Path) -> None:
    fake = FakeSystemctl(session=False)
    msgs = service(tmp_path, fake).enable(plan(tmp_path))
    assert (tmp_path / "home" / ".config" / "autostart" / DESKTOP_NAME).exists()
    assert not (tmp_path / "home" / ".config" / "systemd").exists()
    assert not any("enable" in c for c in fake.calls)
    assert any("desktop autostart entry" in m for m in msgs)
    assert service(tmp_path, fake).status().method == "xdg"


def test_enable_twice_is_the_same_as_once_and_disable_removes_everything(tmp_path: Path) -> None:
    fake = FakeSystemctl()
    svc = service(tmp_path, fake)
    p = plan(tmp_path)
    svc.enable(p)
    svc.enable(p)
    assert svc.status(p).enabled
    svc.disable()
    assert not svc.status(p).enabled
    assert ["systemctl", "--user", "disable", "--now", UNIT_NAME] in fake.calls
    assert svc.disable() == ["Start at login was already off."]


def test_status_reads_back_a_path_with_odd_characters(tmp_path: Path) -> None:
    data = tmp_path / "my data 100%"
    data.mkdir()
    svc = service(tmp_path, FakeSystemctl(active=True))
    p = plan(tmp_path, data, port=8800)
    svc.enable(p)
    st = svc.status(p)
    assert st.enabled and st.running and st.problems == []
    assert st.data_dir == str(data) and st.port == 8800
    assert "running" in " ".join(st.lines())


def test_status_says_so_when_the_app_folder_was_moved(tmp_path: Path) -> None:
    svc = service(tmp_path, FakeSystemctl())
    p = plan(tmp_path)
    svc.enable(p)
    shutil.rmtree(p.repo_root)
    st = svc.status()
    assert st.enabled and any("no longer exists" in x for x in st.problems)
    assert any("moved or deleted" in x for x in st.problems)


def test_status_off_when_nothing_was_set_up(tmp_path: Path) -> None:
    st = service(tmp_path, FakeSystemctl()).status()
    assert not st.enabled and "ppos autostart enable" in st.lines()[0]


def test_other_platforms_say_not_supported(tmp_path: Path) -> None:
    svc = service(tmp_path, FakeSystemctl(), platform="darwin")
    for call in (lambda: svc.enable(plan(tmp_path)), svc.disable, svc.status):
        with pytest.raises(AutostartError, match="only available on Linux"):
            call()
    assert not (tmp_path / "home").exists()


def test_a_failing_systemctl_is_reported_plainly(tmp_path: Path) -> None:
    class Failing(FakeSystemctl):
        def __call__(self, cmd: Sequence[str]) -> RunResult:
            if "enable" in cmd:
                return RunResult(1, "", "Failed to enable unit: boom\n")
            return super().__call__(cmd)

    with pytest.raises(AutostartError, match="boom"):
        service(tmp_path, Failing()).enable(plan(tmp_path))
