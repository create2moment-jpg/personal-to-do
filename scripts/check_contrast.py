#!/usr/bin/env python3
"""WCAG AA (4.5:1) check of the colours the app draws text and icons with (apps/web/src/styles.css).

    python scripts/check_contrast.py

Reads the token values from the stylesheet (so it fails when someone changes a colour badly) and
prints the worst contrast of each over every surface of its theme:

- the text tokens (--text, --text-2, --text-3) and the accent text;
- the semantic text colours (--red-text ... --blue-text: error text, chips, flags, icons) over the
  surfaces AND over the tinted background each chip draws them on (colour mixed into the surface);
- the colour pairs the chips, the demo badge and the avatars actually render.

The themes of styles/themes.css (light palettes, two more dark palettes and the seasonal themes,
each in a light and a dark variant) get the same checks plus the 3:1 ones: the control outline
(--control-border) over every surface, and for the seasonal themes (which set their own accent)
white on the accent (the primary button, 4.5:1) and the accent over the page and card
surfaces (3:1).

Exit code 1 on a failure. Does not need any dependencies.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

CSS = Path(__file__).resolve().parents[1] / "apps" / "web" / "src" / "styles.css"
THEMES_CSS = Path(__file__).resolve().parents[1] / "apps" / "web" / "src" / "styles" / "themes.css"
MIN = 4.5
MIN_UI = 3.0  # WCAG 1.4.11: control outlines, icons and the accent as a UI colour


def lin(c: float) -> float:
    c /= 255
    return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4


def lum(h: str) -> float:
    h = h.lstrip("#")
    r, g, b = (int(h[i : i + 2], 16) for i in (0, 2, 4))
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)


def ratio(a: str, b: str) -> float:
    la, lb = sorted((lum(a), lum(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def mix(a: str, b: str, share_a: float) -> str:
    a, b = a.lstrip("#"), b.lstrip("#")
    return "#" + "".join(
        f"{round(int(a[i : i + 2], 16) * share_a + int(b[i : i + 2], 16) * (1 - share_a)):02x}"
        for i in (0, 2, 4)
    )


def tokens(block: str) -> dict[str, str]:
    return dict(re.findall(r"--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\b", block))


def aliases(block: str) -> dict[str, str]:
    """`--red-text: var(--red)`: a token that is another token (dark themes reuse plain colours)."""
    return dict(re.findall(r"--([a-z0-9-]+):\s*var\(--([a-z0-9-]+)\)", block))


def readable_on(background: str) -> str:
    """The same rule as readableOn() in apps/web/src/lib/contrast.ts."""
    if ratio("#ffffff", background) >= MIN:
        return "#ffffff"
    return "#18181a" if ratio("#18181a", background) >= MIN else "#000000"


def project_icon_checks() -> list[tuple[str, str, float]]:
    """The initial on a project's colour: the palette of the project form and the demo's colours."""
    root = Path(__file__).resolve().parents[1]
    found: set[str] = set()
    for rel in ("apps/web/src/views/ProjectsView.tsx", "packages/ppos/demo.py"):
        text = (root / rel).read_text(encoding="utf-8")
        found.update(re.findall(r"[\"'](#[0-9a-fA-F]{6})[\"']", text))
    return [("project icon initial", f"on {c}", ratio(readable_on(c), c)) for c in sorted(found)]


def main() -> int:
    css = CSS.read_text(encoding="utf-8")
    light = tokens(css[css.index("/* light */") : css.index(':root[data-theme="dark"] {')])
    dark_block = css[css.index(':root[data-theme="dark"] {') :].split("}")[0]
    base_dark = tokens(dark_block)
    themes = {"light": light, "dark": {**light, **base_dark}}
    for name, ref in aliases(dark_block).items():
        if ref in themes["dark"]:
            themes["dark"][name] = themes["dark"][ref]
    for m in re.finditer(r':root\[data-theme="dark"\]\[data-dark="(\w+)"\] \{(.*?)\}', css, re.S):
        themes[m.group(1)] = {**themes["dark"], **tokens(m.group(2))}
        for name, ref in aliases(dark_block).items():  # the plain colours of a dark theme as text
            if ref in themes[m.group(1)]:
                themes[m.group(1)][name] = themes[m.group(1)][ref]
    accents = re.findall(r"--accent: (#[0-9a-fA-F]{6})", css)
    # seasonal themes bring their own accent: the six user accents do not apply
    own_accent: dict[str, str] = {}
    strict: set[str] = set()  # the themes of themes.css: also the 3:1 checks
    tcss = THEMES_CSS.read_text(encoding="utf-8")
    light_re = r':root\[data-theme="light"\]\[data-light="(\w+)"\] \{(.*?)\}'
    season_re = r':root\[data-season="([a-z-]+)"\]\[data-theme="(light|dark)"\] \{(.*?)\}'
    for m in re.finditer(light_re, tcss, re.S):
        themes[m.group(1)] = {**light, **tokens(m.group(2))}
        strict.add(m.group(1))
    for m in re.finditer(r':root\[data-theme="dark"\]\[data-dark="(\w+)"\] \{(.*?)\}', tcss, re.S):
        themes[m.group(1)] = {**themes["dark"], **tokens(m.group(2))}
        strict.add(m.group(1))
    for m in re.finditer(season_re, tcss, re.S):
        name = f"{m.group(1)}-{m.group(2)}"
        themes[name] = {**themes[m.group(2)], **tokens(m.group(3))}
        own_accent[name] = themes[name]["accent"]
        strict.add(name)
    failures = 0
    print(f"{'theme':18} {'text on surfaces':34} {'value':24} ratio")
    for name, t in themes.items():
        accents_here = [own_accent[name]] if name in own_accent else accents
        surfaces = [t[k] for k in ("bg", "bg-sunken", "surface", "surface-2", "surface-hover")]
        if "sky-warm" in t:  # glass cards: at their lightest on the warm corner of the sky
            surfaces.append(mix("#ffe4f5", t["sky-warm"], 0.11))
        checks: list[tuple] = [  # (what, value, ratio[, minimum: 4.5 unless given])
            (k, t[k], min(ratio(t[k], s) for s in surfaces)) for k in ("text", "text-2", "text-3")
        ]
        accent = min(
            ratio(mix(a, t["text"], 0.62), s)
            for a in accents_here
            for s in (t["bg"], t["surface"], t["surface-hover"])
        )
        checks.append(("accent-text (worst accent)", "62% accent + text", accent))
        orange = t["orange"]
        tint = mix(orange, t["bg"], 0.10)
        checks.append(
            ("demo badge", "62% orange + text", ratio(mix(orange, t["text"], 0.62), tint))
        )
        # semantic colours as text or icons: on the plain surfaces and on their own chip tint
        for hue in ("red", "orange", "yellow", "green", "blue"):
            fg = t.get(f"{hue}-text", t[hue])
            tints = [
                mix(t[hue], s, share)
                for s in (t["bg"], t["surface"])
                for share in (0.04, 0.11, 0.14)
            ]
            worst = min(ratio(fg, s) for s in [*surfaces, *tints])
            checks.append((f"{hue}-text (chips, flags, icons)", fg, worst))
        kbd_fg = t["text-2"]
        checks.append(("keyboard hint", "text-2 on surface-2", ratio(kbd_fg, t["surface-2"])))
        if name in strict:
            cb = t["control-border"]
            worst_cb = min(ratio(cb, s) for s in surfaces)
            checks.append(("control outline (3:1)", cb, worst_cb, MIN_UI))
        if name in own_accent:
            acc = own_accent[name]
            checks.append(("primary button text", f"white on {acc}", ratio("#ffffff", acc)))
            worst_acc = min(ratio(acc, t[k]) for k in ("bg", "surface", "surface-2"))
            checks.append(("accent as UI colour (3:1)", acc, worst_acc, MIN_UI))
        for a in accents_here:
            # the key hint inside a primary button ("C" in New capture): white on 22% black
            # over the accent
            kbd_on_button = mix("#000000", a, 0.22)
            checks.append(
                ("keyboard hint on button", f"white on {a}", ratio("#ffffff", kbd_on_button))
            )
        for a in accents_here:
            avatar_bg = mix(a, t["surface"], 0.18)
            checks.append(
                (
                    "avatar initials",
                    f"accent text on {a}",
                    ratio(mix(a, t["text"], 0.62), avatar_bg),
                )
            )
        checks.extend(project_icon_checks())
        for label, value, r, *need in checks:
            ok = r >= (need[0] if need else MIN)
            failures += not ok
            print(f"{name:18} {label:34} {value:24} {r:5.2f} {'ok' if ok else 'FAIL'}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
