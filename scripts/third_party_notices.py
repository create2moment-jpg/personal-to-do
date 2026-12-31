#!/usr/bin/env python3
"""Write THIRD-PARTY-NOTICES.md from the licences of the dependencies that ship with the app.

    .venv/bin/python scripts/third_party_notices.py          # (re)generate the file
    .venv/bin/python scripts/third_party_notices.py --check  # fail if the file is out of date
    .venv/bin/python scripts/third_party_notices.py --rust   # after a new pyrage: fetch the texts

Python: the packages pinned in requirements.lock, read from the active environment
(run it in the project's .venv); what voice set-up adds is listed from
requirements-voice.lock. npm: the production packages in apps/web/package-lock.json,
read from apps/web/node_modules (run `npm ci` first). Identical licence texts are printed once.

The wheel of pyrage holds compiled Rust libraries, listed in the SBOM inside it, but not their
licence texts. ``--rust`` downloads each one from crates.io, compares its SHA-256 with the SBOM and
keeps the licence files in scripts/rust_licences.json; nothing else goes to the network.
"""

from __future__ import annotations

import contextlib
import hashlib
import io
import json
import re
import sys
import tarfile
import urllib.request
from importlib import metadata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "THIRD-PARTY-NOTICES.md"
RUST = ROOT / "scripts" / "rust_licences.json"
LICENCE_FILE = re.compile(r"^(licen[cs]e|copying|notice)", re.IGNORECASE)

MIT_TEXT = "Permission is hereby granted, free of charge"


def norm(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def python_packages() -> list[dict[str, object]]:
    pinned = {}
    for line in (ROOT / "requirements.lock").read_text(encoding="utf-8").splitlines():
        m = re.match(r"^([A-Za-z0-9_.-]+)==([^\s;\\]+)", line)
        if m:
            pinned[norm(m.group(1))] = m.group(2)
    out: list[dict[str, object]] = []
    for name, version in sorted(pinned.items()):
        try:
            dist = metadata.distribution(name)
        except metadata.PackageNotFoundError:
            out.append(
                {
                    "name": name,
                    "version": version,
                    "license": "not installed here (needed on older Python versions only)",
                    "texts": [],
                }
            )
            continue
        meta = dist.metadata
        lic = meta.get("License-Expression") or ""
        if not lic:
            classifiers = [
                c.split("::")[-1].strip()
                for c in meta.get_all("Classifier") or []
                if c.startswith("License ::")
            ]
            lic = (
                "; ".join(classifiers)
                or (meta.get("License") or "").partition("\n")[0][:80]
                or "unknown"
            )
        texts = []
        for f in dist.files or []:
            if LICENCE_FILE.match(Path(str(f)).name):
                with contextlib.suppress(OSError):
                    texts.append(
                        Path(str(dist.locate_file(f))).read_text(encoding="utf-8", errors="replace")
                    )
        if lic == "unknown" and any(MIT_TEXT in t for t in texts):
            lic = "MIT (from its licence file)"
        out.append(
            {
                "name": meta["Name"],
                "version": version,
                "license": lic,
                "texts": texts,
                "url": meta.get("Home-page") or "",
            }
        )
    return out


def npm_packages() -> list[dict[str, object]]:
    web = ROOT / "apps" / "web"
    lock = json.loads((web / "package-lock.json").read_text(encoding="utf-8"))
    out: list[dict[str, object]] = []
    for path, info in sorted(lock.get("packages", {}).items()):
        if not path or info.get("dev") or (info.get("optional") and info.get("devOptional")):
            continue
        folder = web / path
        pkg_json = folder / "package.json"
        lic = info.get("license") or "unknown"
        url = ""
        if pkg_json.exists():
            pkg = json.loads(pkg_json.read_text(encoding="utf-8"))
            raw = pkg.get("license") or pkg.get("licenses")
            lic = (
                raw
                if isinstance(raw, str)
                else (raw or {}).get("type", lic)
                if isinstance(raw, dict)
                else lic
            )
            url = pkg.get("homepage") or ""
        texts = []
        if folder.is_dir():
            for f in sorted(folder.iterdir()):
                if f.is_file() and LICENCE_FILE.match(f.name):
                    texts.append(f.read_text(encoding="utf-8", errors="replace"))
        if lic == "unknown" and any(MIT_TEXT in t for t in texts):
            lic = "MIT (from its licence file)"
        out.append(
            {
                "name": path.split("node_modules/")[-1],
                "version": info.get("version", ""),
                "license": str(lic),
                "texts": texts,
                "url": url,
            }
        )
    return out


def bundled_crates() -> list[dict[str, str]]:
    """What is compiled into the wheel of pyrage (not what was only used to build it)."""
    dist = metadata.distribution("pyrage")
    sbom = next(f for f in dist.files or [] if str(f).endswith(".cyclonedx.json"))
    parts = json.loads(Path(str(dist.locate_file(sbom))).read_text(encoding="utf-8"))["components"]
    out = []
    for c in parts:
        if c.get("scope") == "excluded":
            continue
        one = c["licenses"][0]
        lic = one.get("expression") or one["license"].get("id") or one["license"]["name"]
        lic = "Unicode licence" if lic == "Unknown" else lic  # the SBOM holds only its text
        sha = next(h["content"] for h in c["hashes"] if h["alg"] == "SHA-256")
        out.append({"name": c["name"], "version": c["version"], "license": lic, "sha256": sha})
    return sorted(out, key=lambda c: (c["name"], c["version"]))


def fetch_rust() -> None:
    texts: dict[str, str] = {}
    crates: list[dict[str, object]] = []
    for c in bundled_crates():
        file = f"{c['name']}-{c['version']}"
        url = f"https://static.crates.io/crates/{c['name']}/{file}.crate"
        with urllib.request.urlopen(url, timeout=60) as answer:
            data = answer.read()
        if hashlib.sha256(data).hexdigest() != c["sha256"]:
            raise SystemExit(f"{file}: not the file the SBOM names")
        keys = []
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
            for m in sorted(tar.getmembers(), key=lambda m: m.name):
                inner = m.name.split("/")[1:]
                if not (m.isfile() and len(inner) == 1 and LICENCE_FILE.match(inner[0])):
                    continue
                held = tar.extractfile(m)
                assert held is not None
                text = held.read().decode("utf-8", "replace").replace("\r\n", "\n").strip()
                key = hashlib.sha256(re.sub(r"\s+", " ", text).encode()).hexdigest()[:16]
                texts.setdefault(key, text)
                keys.append(key)
        crates.append({**c, "texts": keys})
        if not keys:
            print(f"{file}: no licence file inside ({c['license']})")
    RUST.write_text(
        json.dumps({"crates": crates, "texts": texts}, indent=1, ensure_ascii=False) + "\n",
        encoding="utf-8",
        newline="\n",
    )


def rust_packages() -> list[dict[str, object]]:
    kept = json.loads(RUST.read_text(encoding="utf-8"))
    has = [(c["name"], c["version"], c["sha256"]) for c in kept["crates"]]
    if has != [(c["name"], c["version"], c["sha256"]) for c in bundled_crates()]:
        raise SystemExit("pyrage bundles other libraries now: run this script with --rust")
    return [{**c, "texts": [kept["texts"][k] for k in c["texts"]]} for c in kept["crates"]]


_MIT = """Permission is hereby granted, free of charge, to any person obtaining a copy of this
software and associated documentation files (the "Software"), to deal in the Software
without restriction, including without limitation the rights to use, copy, modify, merge,
publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons
to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR
PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE
FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE."""


def voice() -> list[str]:
    """What "Set up voice" adds. It is not part of the app and may not be installed where this
    runs, so only the versions come from the lock file."""
    pinned = re.findall(
        r"^(sherpa[A-Za-z0-9_-]*)==([^\s;\\]+)",
        (ROOT / "requirements-voice.lock").read_text(encoding="utf-8"),
        re.M,
    )
    return [
        "## Speaking instead of typing (added only on “Set up voice”)",
        "",
        "Not shipped with the app: fetched onto your computer when you ask for it, from PyPI",
        "(`requirements-voice.lock`) and from the releases of sherpa-onnx on GitHub.",
        "",
        "| What | Version | Licence |",
        "|---|---|---|",
        *(
            f"| {name} (https://github.com/k2-fsa/sherpa-onnx) | {v} | Apache-2.0 |"
            for name, v in pinned
        ),
        "| ONNX Runtime, inside sherpa-onnx-core (https://github.com/microsoft/onnxruntime) "
        "| bundled | MIT |",
        "| Silero VAD, the file `silero_vad.onnx` (https://github.com/snakers4/silero-vad) "
        "| as released by sherpa-onnx | MIT |",
        "| Parakeet TDT 0.6b v3, the speech model, by NVIDIA "
        "(https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) | int8 | CC-BY-4.0 |",
        "",
        "**Parakeet TDT 0.6b v3** © NVIDIA Corporation, licensed under Creative Commons",
        "Attribution 4.0 International (https://creativecommons.org/licenses/by/4.0/). Changed:",
        "converted to ONNX and quantised to 8 bit by the sherpa-onnx project; Personal OS uses it",
        "as released there. No warranty is given.",
        "",
        "The Apache Licence 2.0: https://www.apache.org/licenses/LICENSE-2.0",
        "",
        "ONNX Runtime: Copyright (c) Microsoft Corporation. Silero VAD: Copyright (c) 2020-present",
        "Silero Team. Both under the MIT licence:",
        "",
        "```text",
        _MIT,
        "```",
        "",
    ]


def render() -> str:
    py, js, rust = python_packages(), npm_packages(), rust_packages()
    lines = [
        "# Third-party notices",
        "",
        "Personal OS includes the open-source software below. Each package keeps its own licence;",
        "the licence texts are reproduced after the lists. This file is generated by",
        "`scripts/third_party_notices.py` — do not edit it by hand.",
        "",
    ]
    texts: dict[str, tuple[str, list[str]]] = {}
    for title, pkgs in (
        ("Python packages (server)", py),
        ("Rust libraries inside the pyrage wheel", rust),
        ("npm packages (web app)", js),
    ):
        lines += [f"## {title}", "", "| Package | Version | Licence |", "|---|---|---|"]
        for p in pkgs:
            lines.append(
                f"| {p['name']} | {p['version']} | {str(p['license']).replace('|', '/')} |"
            )
            for t in p["texts"]:  # type: ignore[attr-defined]
                body = re.sub(r"\s+", " ", t).strip()
                if body:
                    key = hashlib.sha256(body.encode()).hexdigest()
                    texts.setdefault(key, (t.strip(), []))[1].append(f"{p['name']} {p['version']}")
        lines.append("")
    lines += voice()
    font = "Barlow Condensed (font)"
    licence = OUT.parent / "apps/web/src/assets/fonts/BarlowCondensed-OFL.txt"
    texts[font] = (licence.read_text(encoding="utf-8").strip(), [font])
    lines += [
        "## Font",
        "",
        "The large type is Barlow Condensed SemiBold by The Barlow Project Authors",
        "(https://github.com/jpt/barlow), SIL Open Font License 1.1: two unchanged files of",
        "@fontsource/barlow-condensed 6.0.2 in `apps/web/src/assets/fonts`.",
        "",
        "## Word list",
        "",
        "`packages/ppos/domain/wordlist.py` is the EFF long word list by Joseph Bonneau,",
        "Electronic Frontier Foundation (https://www.eff.org/dice), licensed CC BY 3.0 US",
        "(https://creativecommons.org/licenses/by/3.0/us/). Changed: four words with a",
        "hyphen are left out.",
        "",
        "## Licence texts",
        "",
    ]
    for n, (text, users) in enumerate(sorted(texts.values(), key=lambda v: v[1][0].lower()), 1):
        shown = ", ".join(sorted(set(users))[:12]) + (" …" if len(set(users)) > 12 else "")
        lines += [f"### {n}. Used by: {shown}", "", "```text", text, "```", ""]
    return "\n".join(lines).rstrip() + "\n"


def main() -> int:
    if "--rust" in sys.argv:
        fetch_rust()
    text = render()
    if "--check" in sys.argv:
        if not OUT.exists() or OUT.read_text(encoding="utf-8") != text:
            print(
                "THIRD-PARTY-NOTICES.md is out of date: run scripts/third_party_notices.py",
                file=sys.stderr,
            )
            return 1
        return 0
    OUT.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {OUT} ({len(text) // 1024} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
