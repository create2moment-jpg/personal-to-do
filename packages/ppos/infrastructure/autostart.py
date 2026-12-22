"""Start Personal OS at login (opt-in), Linux only.

Two ways, tried in this order:

* a **systemd user unit** (``~/.config/systemd/user/ppos.service``): started at login, restarted
  after a crash (not in a tight loop), stopped with ``systemctl --user stop ppos``;
* an **XDG autostart entry** (``~/.config/autostart/personal-os.desktop``) when there is no systemd
  user session (some minimal desktops, containers, WSL without systemd). It starts the app at the
  next graphical login but nothing restarts it after a crash.

No root rights are needed. Nothing here holds a token or any other secret: the unit only names
the program, the data folder and the port. The pairing link that ``ppos serve`` can print is never
produced for a background start (``--service``), so it cannot end up in the log.

Everything that makes file contents is a pure function; running ``systemctl`` goes through an
injected ``Runner`` so tests never touch the real system.
"""

from __future__ import annotations

import re
import sys
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

UNIT_NAME = "ppos.service"
DESKTOP_NAME = "personal-os.desktop"
EXIT_NOT_RETRYABLE = 3  # `ppos serve --service` exits with this when trying again cannot help


class AutostartError(Exception):
    """A plain-language reason why autostart could not be changed."""


@dataclass(frozen=True)
class RunResult:
    returncode: int
    stdout: str = ""
    stderr: str = ""


Runner = Callable[[Sequence[str]], RunResult]


@dataclass(frozen=True)
class Plan:
    """What the background start runs."""

    python: Path  # the interpreter of this install (absolute)
    repo_root: Path  # working directory (the checkout)
    data_dir: Path  # the data folder this install uses
    port: int
    log_file: Path
    no_auto_migrate: bool = False

    def argv(self) -> list[str]:
        return [
            str(self.python),
            "-m",
            "ppos.cli",
            "--data-dir",
            str(self.data_dir),
            "serve",
            "--service",
            "--no-open",
            "--port",
            str(self.port),
            "--log-file",
            str(self.log_file),
        ]


# ------------------------------------------------------------------------------ quoting
def _no_control(value: str) -> str:
    if any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise AutostartError(
            f"a path with a line break or control character cannot be used: {value!r}"
        )
    return value


def quote_systemd(arg: str) -> str:
    """One ExecStart word. Always double-quoted; ``\\``, ``"``, ``%`` (specifier) and ``$``
    (variable) are escaped, so spaces and odd characters in a path stay one argument."""
    arg = _no_control(arg)
    out = arg.replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%").replace("$", "$$")
    return f'"{out}"'


_DESKTOP_RESERVED = re.compile(r"""[\s"'\\><~|&;$*?#()`]""")


def quote_desktop(arg: str) -> str:
    """One Exec word of a desktop entry (the Desktop Entry spec's two layers of escaping: the Exec
    quoting, then the string-value escape of the backslash)."""
    arg = _no_control(arg).replace("%", "%%")
    if not _DESKTOP_RESERVED.search(arg):
        return arg
    quoted = re.sub(r'(["`$\\])', r"\\\1", arg)
    return '"' + quoted.replace("\\", "\\\\") + '"'


# ------------------------------------------------------------------------------ file contents
def render_systemd_unit(plan: Plan) -> str:
    exec_start = " ".join(quote_systemd(a) for a in plan.argv())
    workdir = _no_control(str(plan.repo_root)).replace("%", "%%")
    env = "Environment=PPOS_NO_AUTO_MIGRATE=1\n" if plan.no_auto_migrate else ""
    return (
        "# Written by `ppos autostart enable`. Remove it with `ppos autostart disable`.\n"
        "[Unit]\n"
        "Description=Personal OS (local notes and tasks)\n"
        "# at most 5 starts in 5 minutes, then it stays stopped until the next login or `ppos`\n"
        "StartLimitIntervalSec=300\n"
        "StartLimitBurst=5\n"
        "\n"
        "[Service]\n"
        "Type=simple\n"
        f"WorkingDirectory={workdir}\n"
        f"{env}"
        f"ExecStart={exec_start}\n"
        "Restart=on-failure\n"
        "RestartSec=10\n"
        f"RestartPreventExitStatus={EXIT_NOT_RETRYABLE}\n"
        "TimeoutStopSec=20\n"
        "NoNewPrivileges=yes\n"
        "\n"
        "[Install]\n"
        "WantedBy=default.target\n"
    )


def render_desktop_entry(plan: Plan) -> str:
    exec_line = " ".join(quote_desktop(a) for a in plan.argv())
    path = _no_control(str(plan.repo_root))
    return (
        "[Desktop Entry]\n"
        "Type=Application\n"
        "Name=Personal OS\n"
        "Comment=Starts the Personal OS server in the background at login\n"
        f"Exec={exec_line}\n"
        f"Path={path}\n"
        "Terminal=false\n"
        "NoDisplay=true\n"
        "X-GNOME-Autostart-enabled=true\n"
    )


# ------------------------------------------------------------------------------ locations
def config_home(env: Mapping[str, str], home: Path) -> Path:
    return Path(env.get("XDG_CONFIG_HOME") or home / ".config")


def unit_path(env: Mapping[str, str], home: Path) -> Path:
    return config_home(env, home) / "systemd" / "user" / UNIT_NAME


def desktop_path(env: Mapping[str, str], home: Path) -> Path:
    return config_home(env, home) / "autostart" / DESKTOP_NAME


def default_log_file(env: Mapping[str, str], home: Path) -> Path:
    return Path(env.get("XDG_STATE_HOME") or home / ".local" / "state") / "ppos" / "ppos.log"


def make_plan(
    *,
    repo_root: Path,
    data_dir: Path,
    port: int,
    env: Mapping[str, str],
    home: Path,
    python: Path | None = None,
) -> Plan:
    return Plan(
        python=Path(python or sys.executable).absolute(),
        repo_root=repo_root.resolve(),
        data_dir=data_dir.expanduser().absolute(),
        port=port,
        log_file=default_log_file(env, home).absolute(),
        no_auto_migrate=env.get("PPOS_NO_AUTO_MIGRATE") == "1",
    )


# ------------------------------------------------------------------------------ the service
@dataclass
class Status:
    method: str  # "systemd", "xdg" or "none"
    enabled: bool
    running: bool
    problems: list[str]
    data_dir: str = ""
    port: int | None = None
    log_file: str = ""
    file: str = ""

    def lines(self) -> list[str]:
        if not self.enabled:
            out = ["Start at login: off. Turn it on with `ppos autostart enable`."]
        else:
            how = {"systemd": "a systemd user service", "xdg": "a desktop autostart entry"}[
                self.method
            ]
            out = [
                f"Start at login: on ({how}).",
                f"  now: {'running' if self.running else 'not running'}",
                f"  data folder: {self.data_dir}",
                f"  port: {self.port}",
                f"  log (size-limited): {self.log_file}",
                f"  file: {self.file}",
            ]
        out += [f"  problem: {p}" for p in self.problems]
        return out


class Autostart:
    def __init__(
        self,
        *,
        home: Path,
        env: Mapping[str, str],
        runner: Runner,
        port_free: Callable[[int], bool],
        have_systemctl: Callable[[], bool] = lambda: True,
        platform: str | None = None,
    ) -> None:
        self.home = home
        self.env = env
        self.run = runner
        self.port_free = port_free
        self.have_systemctl = have_systemctl
        self.platform = platform or sys.platform

    # -- helpers
    def supported(self) -> bool:
        return self.platform.startswith("linux")

    def _require_supported(self) -> None:
        if not self.supported():
            raise AutostartError(
                "Start at login is only available on Linux for now "
                "(macOS and Windows are not supported yet)."
            )

    def _systemd_usable(self) -> bool:
        """A systemd user session we can talk to (not just the binary)."""
        if not self.have_systemctl():
            return False
        try:
            return self.run(["systemctl", "--user", "show-environment"]).returncode == 0
        except OSError:
            return False

    @staticmethod
    def _write(path: Path, text: str) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(text, encoding="utf-8")
        tmp.replace(path)

    # -- enable
    def enable(self, plan: Plan) -> list[str]:
        self._require_supported()
        if not plan.python.exists() or not plan.repo_root.is_dir():
            raise AutostartError(
                f"cannot find the program at {plan.python}; run this from the app folder's install"
            )
        messages: list[str] = []
        busy = not self.port_free(plan.port)
        if self._systemd_usable():
            self._write(unit_path(self.env, self.home), render_systemd_unit(plan))
            self._remove(desktop_path(self.env, self.home))  # never both: two starts
            self._checked(["systemctl", "--user", "daemon-reload"])
            self._checked(["systemctl", "--user", "enable", UNIT_NAME])
            if busy:
                messages.append(
                    f"Personal OS is already running on port {plan.port}; the background service "
                    "takes over at your next login, or after `ppos stop`."
                )
            else:
                self._checked(["systemctl", "--user", "start", UNIT_NAME])
                messages.append("Started in the background.")
            messages.append(f"Start at login is on (systemd user service {UNIT_NAME}).")
        else:
            self._write(desktop_path(self.env, self.home), render_desktop_entry(plan))
            self._remove(unit_path(self.env, self.home))
            messages.append(
                "No systemd user session was found, so a desktop autostart entry was added: "
                "the app starts at your next graphical login (nothing restarts it after a crash)."
            )
        messages.append(f"Log (size-limited): {plan.log_file}")
        return messages

    def _checked(self, cmd: Sequence[str]) -> None:
        r = self.run(cmd)
        if r.returncode != 0:
            detail = (r.stderr or r.stdout).strip().splitlines()
            raise AutostartError(
                f"`{' '.join(cmd)}` failed: {detail[-1] if detail else r.returncode}"
            )

    @staticmethod
    def _remove(path: Path) -> bool:
        try:
            path.unlink()
            return True
        except FileNotFoundError:
            return False

    # -- disable
    def disable(self) -> list[str]:
        self._require_supported()
        messages: list[str] = []
        unit = unit_path(self.env, self.home)
        if unit.exists():
            if self._systemd_usable():
                # stops the background copy too (the data is safe; `ppos` starts the app again)
                self.run(["systemctl", "--user", "disable", "--now", UNIT_NAME])
            self._remove(unit)
            if self._systemd_usable():
                self.run(["systemctl", "--user", "daemon-reload"])
            messages.append("The systemd user service was removed and stopped.")
        if self._remove(desktop_path(self.env, self.home)):
            messages.append(
                "The desktop autostart entry was removed (a copy running now keeps running)."
            )
        if not messages:
            messages.append("Start at login was already off.")
        return messages

    # -- status
    def status(self, plan: Plan | None = None) -> Status:
        self._require_supported()
        unit = unit_path(self.env, self.home)
        desk = desktop_path(self.env, self.home)
        if unit.exists():
            text = unit.read_text(encoding="utf-8", errors="replace")
            running = False
            if self._systemd_usable():
                running = (
                    self.run(["systemctl", "--user", "is-active", UNIT_NAME]).stdout.strip()
                    == "active"
                )
            st = Status("systemd", True, running, [], file=str(unit))
            self._describe(st, text, r"^ExecStart=(.*)$", plan)
            return st
        if desk.exists():
            text = desk.read_text(encoding="utf-8", errors="replace")
            st = Status("xdg", True, False, [], file=str(desk))
            self._describe(st, text, r"^Exec=(.*)$", plan)
            return st
        return Status("none", False, False, [])

    def _describe(self, st: Status, text: str, pattern: str, plan: Plan | None) -> None:
        m = re.search(pattern, text, re.M)
        words = _split_words(m.group(1)) if m else []
        for flag, attr in (
            ("--data-dir", "data_dir"),
            ("--port", "port"),
            ("--log-file", "log_file"),
        ):
            if flag in words and words.index(flag) + 1 < len(words):
                v = words[words.index(flag) + 1]
                setattr(st, attr, int(v) if attr == "port" and v.isdigit() else v)
        if words and not Path(words[0]).exists():
            st.problems.append(
                f"the program {words[0]} no longer exists (was the app folder moved or deleted?). "
                "Run `ppos autostart enable` from the new folder, or `ppos autostart disable`."
            )
        elif st.data_dir and not Path(st.data_dir).is_dir():
            st.problems.append(f"the data folder {st.data_dir} does not exist")
        wd = re.search(r"^(?:WorkingDirectory|Path)=(.*)$", text, re.M)
        if wd and not Path(wd.group(1).replace("%%", "%")).is_dir():
            st.problems.append(
                f"the app folder {wd.group(1)} no longer exists (moved or deleted?). "
                "Run `ppos autostart enable` from the new folder, or `ppos autostart disable`."
            )
        if plan is not None and not st.problems:
            if st.data_dir and Path(st.data_dir) != plan.data_dir:
                st.problems.append(
                    f"it uses another data folder than this install ({plan.data_dir})"
                )
            if st.port is not None and st.port != plan.port:
                st.problems.append(f"it uses port {st.port}, this install uses {plan.port}")


def _split_words(line: str) -> list[str]:
    """Undo ``quote_systemd`` / ``quote_desktop`` enough to read the words back (for status)."""
    words: list[str] = []
    for m in re.finditer(r'"((?:\\.|[^"\\])*)"|(\S+)', line):
        if m.group(1) is not None:
            w = re.sub(r"\\(.)", r"\1", m.group(1)).replace("%%", "%").replace("$$", "$")
        else:
            w = m.group(2).replace("%%", "%")
        words.append(w)
    return words
