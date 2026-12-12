import { useEffect, useState } from "react";
import type { DecorLevel } from "./seasonFx";
import { dayOf, deviceZone, type HemisphereChoice, type Hemisphere, resolveHemisphere, resolveSeason, SEASON_LABELS, type SeasonChoice, type SeasonalTheme, isSeasonalTheme } from "./season";

export type ThemeMode = "system" | "light" | "dark";
export type Accent = "indigo" | "violet" | "blue" | "teal" | "amber" | "rose";
export type Density = "comfortable" | "compact";
export type DisplaySize = "auto" | "compact" | "comfortable" | "large" | "xl";
export type Celebrations = "on" | "subtle" | "off";
export type DarkPalette = "graphite" | "obsidian" | "midnight" | "forest" | "aubergine" | "harbor" | "ember";
export type LightPalette = "classic" | "paper" | "mist" | "sage";

/** Dark palettes: [name, description, background, surface] for previews. */
export const DARK_PALETTES: Record<DarkPalette, { label: string; hint: string; bg: string; surface: string; text?: string }> = {
  graphite: { label: "Graphite", hint: "Neutral near-black (default)", bg: "#0e0e10", surface: "#161618" },
  obsidian: { label: "Obsidian", hint: "True black, ideal for OLED", bg: "#000000", surface: "#0c0c0d" },
  midnight: { label: "Midnight", hint: "Deep navy", bg: "#0b1020", surface: "#111831" },
  forest: { label: "Forest", hint: "Green-tinted night", bg: "#0b110e", surface: "#111a15" },
  aubergine: { label: "Aubergine", hint: "Deep plum", bg: "#120d16", surface: "#1a1320" },
  harbor: { label: "Harbor", hint: "Deep sea blue", bg: "#08141f", surface: "#0e1e2d", text: "#e6eef6" },
  ember: { label: "Ember", hint: "Warm charcoal", bg: "#14110f", surface: "#1d1916", text: "#f2ebe3" },
};

/** Light palettes, like the dark ones: for previews (the colours themselves live in styles/themes.css). */
export const LIGHT_PALETTES: Record<LightPalette, { label: string; hint: string; bg: string; surface: string; text: string }> = {
  classic: { label: "Classic", hint: "Clean white (default)", bg: "#f7f7f5", surface: "#ffffff", text: "#18181a" },
  paper: { label: "Paper", hint: "Warm off-white", bg: "#f6f1e7", surface: "#fffdf8", text: "#231f19" },
  mist: { label: "Mist", hint: "Cool grey-blue", bg: "#eef2f6", surface: "#fcfdfe", text: "#17202b" },
  sage: { label: "Sage", hint: "Soft green", bg: "#eff3ec", surface: "#fbfdf9", text: "#172019" },
};

/** Seasonal themes: a light and a dark variant each. `accent` is the theme's own accent colour. */
export const SEASONAL_PALETTES: Record<SeasonalTheme, { label: string; hint: string; light: { bg: string; surface: string; text: string; accent: string }; dark: { bg: string; surface: string; text: string; accent: string } }> = {
  "winter-festive": {
    label: SEASON_LABELS["winter-festive"], hint: "Evergreen, red and gold, a touch of snow",
    light: { bg: "#f2f6f8", surface: "#ffffff", text: "#13231b", accent: "#1f6b4a" },
    dark: { bg: "#0a1226", surface: "#101a33", text: "#eaf0fb", accent: "#c7383e" },
  },
  winter: {
    label: SEASON_LABELS.winter, hint: "Icy blues",
    light: { bg: "#edf4f9", surface: "#fbfdff", text: "#10222f", accent: "#1f6fa8" },
    dark: { bg: "#0b1721", surface: "#112230", text: "#e7f1f8", accent: "#2d78b3" },
  },
  spring: {
    label: SEASON_LABELS.spring, hint: "Fresh greens, blossom pink",
    light: { bg: "#f3f8ee", surface: "#fcfef9", text: "#1b2a1d", accent: "#b23a6a" },
    dark: { bg: "#0d1a12", surface: "#13241a", text: "#e9f3ea", accent: "#c14476" },
  },
  summer: {
    label: SEASON_LABELS.summer, hint: "Warm sand, sea blue",
    light: { bg: "#f8f0e1", surface: "#fffcf4", text: "#221c10", accent: "#0c6c8a" },
    dark: { bg: "#0a171d", surface: "#0f222b", text: "#f2e9d6", accent: "#1d78a5" },
  },
  autumn: {
    label: SEASON_LABELS.autumn, hint: "Amber, rust, deep red",
    light: { bg: "#f8efe4", surface: "#fffaf2", text: "#2b1c13", accent: "#a8411e" },
    dark: { bg: "#1a1210", surface: "#241915", text: "#f6e9dd", accent: "#bb4c20" },
  },
};

export interface Appearance {
  theme: ThemeMode;
  accent: Accent;
  density: Density;
  dark: DarkPalette;
  /** The light palette (the dark one is `dark`). */
  light: LightPalette;
  /** "off" = the light/dark palettes above, "auto" = the season of today's date, or a fixed seasonal theme. */
  season: SeasonChoice;
  /** Where the seasons come from; "auto" reads the time zone of this device. */
  hemisphere: HemisphereChoice;
  /** Seasonal decorations: off, subtle (static touches and light particles) or full (default). */
  decor: DecorLevel;
  /** At Full, the snow falls in front of the cards (faint, never over menus or dialogs); off = behind them. */
  snowFront: boolean;
  /** A short burst of snowflakes from the checkbox when a task is completed (festive theme). */
  burst: boolean;
  display: DisplaySize;
  celebrations: Celebrations;
}

export const ACCENTS: Record<Accent, { label: string; swatch: string }> = {
  indigo: { label: "Indigo", swatch: "#5b5bd6" },
  violet: { label: "Violet", swatch: "#7c5cdb" },
  blue: { label: "Ocean", swatch: "#2f7de1" },
  teal: { label: "Teal", swatch: "#12a594" },
  amber: { label: "Amber", swatch: "#d9822b" },
  rose: { label: "Rose", swatch: "#d6407a" },
};

const KEY = "ppos.appearance";
const DEFAULTS: Appearance = { theme: "system", accent: "indigo", density: "comfortable", dark: "graphite", light: "classic", season: "off", hemisphere: "auto", decor: "full", snowFront: true, burst: true, display: "auto", celebrations: "on" };

// UI preferences only (per browser). Never personal content.
export function loadAppearance(): Appearance {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? sanitize({ ...DEFAULTS, ...(JSON.parse(raw) as Partial<Appearance>) }) : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

/** Stored values from an older or hand-edited version: anything unknown falls back to the default. */
function sanitize(a: Appearance): Appearance {
  return {
    ...a,
    dark: a.dark in DARK_PALETTES ? a.dark : DEFAULTS.dark,
    light: a.light in LIGHT_PALETTES ? a.light : DEFAULTS.light,
    season: a.season === "off" || a.season === "auto" || isSeasonalTheme(a.season) ? a.season : "off",
    hemisphere: a.hemisphere === "north" || a.hemisphere === "south" ? a.hemisphere : "auto",
    // `decorations: false` was the earlier on/off switch
    decor: a.decor === "off" || a.decor === "subtle" || a.decor === "full" ? a.decor : (a as unknown as { decorations?: boolean }).decorations === false ? "off" : "full",
    snowFront: a.snowFront !== false,
    burst: a.burst !== false,
  };
}

export function prefersDark(a: Appearance): boolean {
  return a.theme === "dark" || (a.theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

export function hemisphereOf(a: Appearance): Hemisphere {
  return resolveHemisphere(a.hemisphere, deviceZone());
}

/** The seasonal theme in force right now (null when seasonal themes are off). */
export function activeSeason(a: Appearance, now: Date = new Date()): SeasonalTheme | null {
  return resolveSeason(a.season, dayOf(now), hemisphereOf(a));
}

export function applyAppearance(a: Appearance) {
  const root = document.documentElement;
  const dark = prefersDark(a);
  const season = activeSeason(a);
  root.dataset.theme = dark ? "dark" : "light";
  root.dataset.accent = a.accent;
  root.dataset.density = a.density;
  // a seasonal theme replaces the palettes: "season" matches none of the palette rules
  root.dataset.dark = season ? "season" : a.dark;
  root.dataset.light = season ? "season" : a.light;
  if (season) root.dataset.season = season;
  else delete root.dataset.season;
  // decorations belong to seasonal themes; the stylesheet also hides the moving ones under prefers-reduced-motion
  root.dataset.decor = season ? a.decor : "off";
  // set for every theme that has its own contrast-checked control borders (styles/themes.css)
  if (season || (!dark && a.light !== "classic") || (dark && (a.dark === "harbor" || a.dark === "ember"))) root.dataset.themed = "";
  else delete root.dataset.themed;
  root.dataset.display = a.display;
  const bg = season ? SEASONAL_PALETTES[season][dark ? "dark" : "light"].bg : dark ? DARK_PALETTES[a.dark].bg : LIGHT_PALETTES[a.light].bg;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bg);
}

const listeners = new Set<(a: Appearance) => void>();

export function setAppearance(a: Appearance) {
  try {
    localStorage.setItem(KEY, JSON.stringify(a));
  } catch {
    /* storage unavailable: still apply for this session */
  }
  applyAppearance(a);
  listeners.forEach((l) => l(a));
}

export function useAppearance(): [Appearance, (patch: Partial<Appearance>) => void] {
  const [value, setValue] = useState(loadAppearance);
  useEffect(() => {
    listeners.add(setValue);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyAppearance(loadAppearance());
    mq.addEventListener("change", onChange);
    window.addEventListener("focus", onChange); // "Seasonal (auto)": pick up a new day when the tab comes back
    return () => {
      listeners.delete(setValue);
      mq.removeEventListener("change", onChange);
      window.removeEventListener("focus", onChange);
    };
  }, []);
  return [value, (patch) => setAppearance({ ...value, ...patch })];
}
