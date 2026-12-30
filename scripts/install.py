#!/usr/bin/env python3
"""Install Personal OS on this machine — Windows, macOS or Linux.

    python scripts/install.py [--data-dir DIR] [--demo] [--no-env]

Needs only Python 3.10 or newer. Node.js is needed only when the web app has
not been built yet (a ready-made bundle from CI already contains it).

- creates .venv and installs the hash-locked Python dependencies. The app itself is an
  "editable" install that points at this folder (it reads its migrations and web files from
  here): if you move the folder, run this script again there; your data is unaffected.
  To remove it again: `ppos uninstall`.
- builds the web app if it is missing and Node.js 20+ is available
- sets the data folder (default: PersonalProductivityData in your home) in .env
- optionally creates a demo workspace
Nothing is sent anywhere except the package downloads; your data stays local.
"""

from __future__ import annotations

import argparse
import os
import re
import shlex
import shutil
import subprocess
import sys
import venv
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for _stream in (sys.stdout, sys.stderr):  # Windows consoles may be cp1252: never crash on "▸"
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(errors="replace")
WINDOWS = os.name == "nt"


def say(msg: str) -> None:
    print(f"▸ {msg}", flush=True)


def fail(msg: str) -> None:
    print(f"✗ {msg}", file=sys.stderr)
    sys.exit(1)


def run(args: list[str], cwd: Path = ROOT) -> None:
    result = subprocess.run(args, cwd=cwd, check=False)  # noqa: S603 - fixed commands
    if result.returncode != 0:
        fail(f"command failed: {' '.join(args)}")


def quote(path: object) -> str:
    """A path as it must be typed in a shell: quoted when it holds spaces or special characters."""
    text = str(path)
    if WINDOWS:
        return f'"{text}"' if re.search(r'[\s&()^%!;,=\'"]', text) else text
    return shlex.quote(text)


def has_pending_migrations(output: str) -> bool:
    """`ppos doctor` of an older database prints "schema: v34, 2 pending"."""
    m = re.search(r"schema:\s+v(\d+), (\d+) pending", output)
    return bool(m and int(m.group(1)) > 0 and int(m.group(2)) > 0)


def venv_bin(venv_dir: Path, name: str) -> Path:
    if WINDOWS:
        return venv_dir / "Scripts" / f"{name}.exe"
    return venv_dir / "bin" / name


def web_built() -> bool:
    return (ROOT / "apps" / "web" / "dist" / "index.html").exists()


def build_web() -> None:
    node = shutil.which("node")
    npm = shutil.which("npm.cmd" if WINDOWS else "npm") or shutil.which("npm")
    if not node or not npm:
        fail(
            "The web app is not built and Node.js is not installed.\n"
            "  Easiest: download the ready-made bundle (personal-os-bundle.zip) from the\n"
            "  project's Releases page, unzip it and run this script again — it needs\n"
            "  only Python. Or install Node.js 20+ (https://nodejs.org/)."
        )
    out = subprocess.run([node, "-p", "process.versions.node"], capture_output=True, text=True)  # noqa: S603
    if int((out.stdout or "0").split(".")[0] or 0) < 20:
        fail("Node.js 20 or newer is required to build the web app")
    say("Building the web app")
    web = ROOT / "apps" / "web"
    run([npm, "ci", "--no-audit", "--no-fund", "--silent"], cwd=web)
    run([npm, "run", "build", "--silent"], cwd=web)


def set_names(path: Path) -> set[str]:
    """The names a settings file gives a value, in capitals (the app reads any letter case)."""
    if not path.is_file():
        return set()
    text = path.read_text(encoding="utf-8", errors="replace")
    found = re.findall(r"""(?m)^[ \t]*(?:export[ \t]+)?['"]?(\w+)['"]?[ \t]*=[ \t]*\S""", text)
    return {name.upper() for name in found}


def stop_on_old_name() -> None:
    """Only LOCAL_DATA_DIR, which the app does not read: going on would use another folder."""
    if os.name == "nt":
        user = Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming")
        user = user / "PersonalOS" / ".env"
    else:
        user = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "ppos" / ".env"
    places = [("in the environment", {k.upper() for k, v in os.environ.items() if v})]
    places += [(f"in {p}", set_names(p)) for p in (ROOT / ".env", user)]
    if any("PPOS_LOCAL_DATA_DIR" in names for _, names in places):
        return
    for where, names in places:
        if "LOCAL_DATA_DIR" in names:
            fail(
                f"Only LOCAL_DATA_DIR is set ({where}), which Personal OS does not read: set "
                "PPOS_LOCAL_DATA_DIR instead. Nothing was done."
            )


def write_env(data_dir: Path) -> bool:
    """Save the data folder in .env. False when .env already names one (it is kept as it is)."""
    env = ROOT / ".env"
    if "PPOS_LOCAL_DATA_DIR" in set_names(env):
        say("Keeping the data folder already set in .env")
        return False
    with env.open("a", encoding="utf-8") as f:
        f.write(f"PPOS_LOCAL_DATA_DIR={data_dir}\n")
    say(f"Data folder: {data_dir} (saved in .env)")
    return True


def other_ppos(venv_dir: Path) -> tuple[str, Path | None] | None:
    """What `ppos` in a terminal runs when it is not this checkout: what it is, and the shell file
    that says so. A function or alias wins over a program on the PATH."""
    if WINDOWS:
        return None
    ours = str(ROOT / "commands" / "ppos.sh")
    defines = re.compile(r"[ \t]*(function[ \t]+ppos\b|ppos[ \t]*\(\)|alias[ \t]+ppos=)")
    defined = False
    for name in (".zshrc", ".bashrc"):
        rc = Path.home() / name
        if not rc.is_file():
            continue
        lines = rc.read_text(encoding="utf-8", errors="replace").splitlines()
        starts = [n for n, line in enumerate(lines) if defines.match(line)]
        if not starts:
            continue
        defined = True  # the last one wins; a function may go on over several lines
        body = lines[starts[-1]]
        if body.rstrip().endswith(("{", "(")):
            rest = lines[starts[-1] + 1 :]
            end = next((n for n, line in enumerate(rest) if line.startswith("}")), len(rest))
            body = "\n".join([body, *rest[:end]])
        if ours not in body.replace("\\", ""):
            return f"a function or alias in ~/{name}", rc
    found = None if defined else shutil.which("ppos")
    if found and Path(found).resolve() not in (
        venv_bin(venv_dir, "ppos").resolve(),
        Path(ours).resolve(),
    ):
        return f"the program {found}", None
    return None


def shell_note(venv_dir: Path, data_dir: Path | None) -> str | None:
    """One line about another `ppos`, with the command that sets it right. Nothing is changed."""
    if (other := other_ppos(venv_dir)) is None:
        return None
    what, rc = other
    command = quote(ROOT / "commands" / "install-shell.sh")
    usual = Path.home() / (".bashrc" if os.environ.get("SHELL", "").endswith("bash") else ".zshrc")
    if rc is not None and rc != usual:
        command += f" --rc {quote(rc)}"
    if data_dir is not None:
        command += f" --data-dir {quote(data_dir)}"
    return f"! `ppos` in your terminal is not this copy but {what}. To set it right: {command}"


def main() -> None:
    p = argparse.ArgumentParser(description="Install Personal OS on this machine.")
    p.add_argument(
        "--data-dir",
        type=Path,
        default=None,
        help="where your data lives (default: ~/PersonalProductivityData); saved in .env."
        " With --demo the demo workspace goes next to it (<folder>-demo), never into it",
    )
    p.add_argument("--demo", action="store_true", help="also create a demo workspace")
    p.add_argument("--no-env", action="store_true", help="do not write the data folder to .env")
    p.add_argument(
        "--venv",
        type=Path,
        default=Path(os.environ.get("PPOS_VENV", ROOT / ".venv")),
        help="folder for the Python environment (default: .venv here)",
    )
    a = p.parse_args()
    stop_on_old_name()

    if sys.version_info < (3, 10):  # noqa: UP036 - runs before the venv exists
        fail("Python 3.10 or newer is required (https://www.python.org/downloads/)")
    say(f"Using Python {sys.version.split()[0]}")

    py = venv_bin(a.venv, "python")
    if not py.exists():
        say(f"Creating virtual environment in {a.venv}")
        venv.create(a.venv, with_pip=True)
    say("Installing Python dependencies (pinned, hash-checked)")
    uv = shutil.which("uv")
    if uv:
        run(
            [
                uv,
                "pip",
                "install",
                "-q",
                "--python",
                str(py),
                "--require-hashes",
                "-r",
                "requirements.lock",
            ]
        )
        run([uv, "pip", "install", "-q", "--python", str(py), "--no-deps", "-e", "."])
    else:
        run([str(py), "-m", "pip", "install", "-q", "--upgrade", "pip==25.0.1"])
        run([str(py), "-m", "pip", "install", "-q", "--require-hashes", "-r", "requirements.lock"])
        run([str(py), "-m", "pip", "install", "-q", "--no-deps", "-e", "."])

    if web_built():
        say("Web app already built — Node.js not needed")
    else:
        build_web()

    given_dir = a.data_dir is not None
    data_dir = (a.data_dir or Path.home() / "PersonalProductivityData").expanduser()
    # The folder .env names is the one in use (an upgrade copies its old .env in): the check
    # must look there, not at the default this script was started with.
    wrote_env = False if a.no_env else write_env(data_dir)
    kept_env = not a.no_env and not wrote_env
    ppos = venv_bin(a.venv, "ppos")
    doctor = [str(ppos), *([] if kept_env else ["--data-dir", str(data_dir)]), "doctor"]
    checked = subprocess.run(  # noqa: S603 - fixed command
        doctor, cwd=ROOT, check=False, stdout=subprocess.PIPE, text=True, errors="replace"
    )
    print(checked.stdout, end="", flush=True)
    if checked.returncode != 0:
        fail(f"command failed: {' '.join(doctor)}")
    behind = has_pending_migrations(checked.stdout)
    # never seed the demo into the real data folder: demo records would mix with the user's own
    demo_dir = (
        data_dir.with_name(data_dir.name + "-demo")
        if given_dir
        else Path.home() / "PersonalProductivityDemo"
    )
    if a.demo:
        say(f"Creating a demo workspace in {demo_dir}")
        subprocess.run([str(ppos), "--data-dir", str(demo_dir), "demo"], check=False)  # noqa: S603

    # --no-env does not save the data folder, so every command it prints must name it
    cmd = f"{quote(ppos)} --data-dir {quote(data_dir)}" if a.no_env else quote(ppos)
    first = (
        "\n  Your data is from an older version: it is updated when the app starts, after a backup."
        if behind
        else ""
    )
    print(f"""
✓ Personal OS is installed.
{first}
  Start it:          {cmd} serve
  It opens your browser by itself, already signed in through a one-time pairing link
  (`{cmd} pair` makes another link for a second browser or device).
  Then, in Chrome or Edge, choose "Install Personal OS" from the address bar
  to get it as an app in your dock / start menu.

  Local AI (optional): Settings → Local AI, e.g. http://127.0.0.1:8080/v1
  Encrypted backup:    {cmd} backup --encrypt""")
    if a.demo:
        print(f"  Demo workspace:      {quote(ppos)} --data-dir {quote(demo_dir)} serve")
    if note := shell_note(a.venv, data_dir if a.no_env and given_dir else None):
        print(f"\n{note}")


if __name__ == "__main__":
    main()
