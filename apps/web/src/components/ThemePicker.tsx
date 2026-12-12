import { Check } from "lucide-react";
import { type KeyboardEvent, useRef, useState } from "react";
import { type Appearance, DARK_PALETTES, type DarkPalette, hemisphereOf, LIGHT_PALETTES, type LightPalette, prefersDark, SEASONAL_PALETTES, useAppearance } from "../lib/theme";
import { dayOf, SEASONAL_THEMES, seasonInfo, type SeasonalTheme } from "../lib/season";

interface Tile {
  id: string;
  group: "Light" | "Dark" | "Seasonal";
  label: string;
  aria: string;
  hint: string;
  bg: string;
  surface: string;
  text: string;
  accent?: string;
  pressed: boolean;
  pick: () => void;
}

function tiles(a: Appearance, set: (p: Partial<Appearance>) => void): Tile[] {
  const dark = prefersDark(a);
  const seasonal = a.season !== "off";
  const out: Tile[] = [];
  // picking a palette also leaves the seasonal theme, and switches to the matching mode when the mode would hide it
  for (const id of Object.keys(LIGHT_PALETTES) as LightPalette[]) {
    const p = LIGHT_PALETTES[id];
    out.push({
      id: `light-${id}`, group: "Light", label: p.label, aria: `${p.label} light palette`, hint: p.hint, bg: p.bg, surface: p.surface, text: p.text,
      pressed: !seasonal && a.light === id,
      pick: () => set({ light: id, season: "off", theme: dark ? "light" : a.theme }),
    });
  }
  for (const id of Object.keys(DARK_PALETTES) as DarkPalette[]) {
    const p = DARK_PALETTES[id];
    out.push({
      id: `dark-${id}`, group: "Dark", label: p.label, aria: `${p.label} dark palette`, hint: p.hint, bg: p.bg, surface: p.surface, text: p.text ?? "#ededef",
      pressed: !seasonal && a.dark === id,
      pick: () => set({ dark: id, season: "off", theme: dark ? a.theme : "dark" }),
    });
  }
  const now = seasonInfo(dayOf(new Date()), hemisphereOf(a));
  const variant = (t: SeasonalTheme) => SEASONAL_PALETTES[t][dark ? "dark" : "light"];
  out.push({
    id: "season-auto", group: "Seasonal", label: "Seasonal (auto)", aria: "Seasonal (auto) theme",
    hint: `Seasonal: ${now.label} until ${now.until}`, ...variant(now.theme), pressed: a.season === "auto", pick: () => set({ season: "auto" }),
  });
  for (const t of SEASONAL_THEMES) {
    const p = SEASONAL_PALETTES[t];
    out.push({ id: `season-${t}`, group: "Seasonal", label: p.label, aria: `${p.label} seasonal theme`, hint: p.hint, ...variant(t), pressed: a.season === t, pick: () => set({ season: t }) });
  }
  return out;
}

/** Light / Dark / Seasonal palettes as swatch tiles. One tab stop; the arrow keys, Home and End move between tiles. */
export function ThemePicker() {
  const [a, set] = useAppearance();
  const all = tiles(a, set);
  const root = useRef<HTMLDivElement>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const tabbable = focusId && all.some((t) => t.id === focusId) ? focusId : (all.find((t) => t.pressed) ?? all[0]!).id;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys = ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Home", "End"];
    if (!keys.includes(e.key)) return;
    const buttons = Array.from(root.current?.querySelectorAll<HTMLButtonElement>("[data-tile]") ?? []);
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    let next = i;
    if (e.key === "ArrowRight") next = Math.min(buttons.length - 1, i + 1);
    else if (e.key === "ArrowLeft") next = Math.max(0, i - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = buttons.length - 1;
    else {
      // up / down: the nearest tile in the row above or below (the grids wrap differently at each width)
      const here = buttons[i]!.getBoundingClientRect();
      const dir = e.key === "ArrowDown" ? 1 : -1;
      const rows = buttons
        .map((b, idx) => ({ idx, r: b.getBoundingClientRect() }))
        .filter(({ r }) => (r.top - here.top) * dir > 4);
      if (rows.length) {
        const nearestRow = Math.min(...rows.map(({ r }) => Math.abs(r.top - here.top)));
        const inRow = rows.filter(({ r }) => Math.abs(Math.abs(r.top - here.top) - nearestRow) < 4);
        next = inRow.reduce((best, c) => (Math.abs(c.r.left - here.left) < Math.abs(best.r.left - here.left) ? c : best)).idx;
      }
    }
    buttons[next]?.focus();
  };

  const groups = ["Light", "Dark", "Seasonal"] as const;
  return (
    <div className="theme-picker" ref={root} onKeyDown={onKeyDown}>
      {groups.map((g) => (
        <div key={g} className="theme-group">
          <div className="theme-group-title" id={`theme-group-${g}`}>{g}</div>
          <div className="palette-grid" role="group" aria-labelledby={`theme-group-${g}`}>
            {all.filter((t) => t.group === g).map((t) => (
              <button
                key={t.id}
                data-tile
                className="palette-tile theme-tile"
                aria-pressed={t.pressed}
                aria-label={t.aria}
                tabIndex={t.id === tabbable ? 0 : -1}
                onFocus={() => setFocusId(t.id)}
                onClick={t.pick}
              >
                <span className="palette-preview" style={{ background: t.bg, ["--pv-text" as string]: t.text }}>
                  <span style={{ background: t.surface }} />
                  <span style={{ background: t.surface, width: "60%" }} />
                  <em style={{ background: t.text }} />
                  <i style={{ background: t.accent ?? "var(--accent)" }} />
                </span>
                <span className="palette-name">
                  {t.label} {t.pressed && <Check size={13} strokeWidth={3} />}
                </span>
                <span className="palette-hint">{t.hint}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
