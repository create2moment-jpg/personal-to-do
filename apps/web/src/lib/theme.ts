import { useEffect, useState } from "react";
import type { DecorLevel } from "./seasonFx";
import { safeAccent } from "./contrast";
import { getEffectiveLayout, subscribeLayout, updateActive } from "./layoutStore";
import { ALL_NAV } from "./nav";
import { dayOf, deviceZone, type HemisphereChoice, type Hemisphere, resolveHemisphere, resolveSeason, SEASON_LABELS, type SeasonChoice, type SeasonalTheme, isSeasonalTheme } from "./season";

export type ThemeMode = "system" | "light" | "dark";
export type Accent = "indigo" | "violet" | "blue" | "teal" | "amber" | "rose" | "green" | "pink" | "orange" | "graphite" | "custom";
export type FontChoice = "system" | "inter" | "serif" | "mono";
export type Roundness = "sharp" | "default" | "round";
export type MotionPref = "system" | "reduced" | "full";
export type SidebarMode = "always" | "hover" | "icons";
export type DockMode = "shown" | "hover" | "hidden";
export type SidebarWidth = "narrow" | "default" | "wide";
export type Density = "comfortable" | "compact";
export type DisplaySize = "auto" | "compact" | "comfortable" | "large" | "xl";
export type Celebrations = "on" | "subtle" | "off";
export type DarkPalette = "graphite" | "obsidian" | "midnight" | "forest" | "aubergine" | "harbor" | "ember" | "dusk";
export type LightPalette = "classic" | "paper" | "mist" | "sage";

/** Dark palettes: [name, description, background, surface] for previews. */
export const DARK_PALETTES: Record<DarkPalette, { label: string; hint: string; bg: string; surface: string; text?: string }> = {
  graphite: { label: "Graphite", hint: "Neutral near-black", bg: "#0e0e10", surface: "#161618" },
  obsidian: { label: "Obsidian", hint: "True black, ideal for OLED", bg: "#000000", surface: "#0c0c0d" },
  midnight: { label: "Midnight", hint: "Deep navy", bg: "#0b1020", surface: "#111831" },
  forest: { label: "Forest", hint: "Green-tinted night", bg: "#0b110e", surface: "#111a15" },
  aubergine: { label: "Aubergine", hint: "Deep plum", bg: "#120d16", surface: "#1a1320" },
  harbor: { label: "Harbor", hint: "Deep sea blue", bg: "#08141f", surface: "#0e1e2d", text: "#e6eef6" },
  ember: { label: "Ember", hint: "Warm charcoal", bg: "#14110f", surface: "#1d1916", text: "#f2ebe3" },
  dusk: { label: "Dusk", hint: "Plum to wine, glass cards (default)", bg: "#190f20", surface: "#2a1d31", text: "#f7eef4" },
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
  /** Colour used when `accent` is "custom"; made contrast-safe when applied (see safeAccent). */
  customAccent: string;
  font: FontChoice;
  /** Base font size in px; 0 follows "Display size". */
  fontSize: number;
  radius: Roundness;
  motion: MotionPref;
  /** Blur behind dialogs, the hover sidebar and sticky headers. */
  translucent: boolean;
  /** The left navigation: always shown, only on hover (hidden off-canvas), or a narrow icon rail. */
  sidebar: SidebarMode;
  sidebarWidth: SidebarWidth;
  /** The right-hand gadget dock. */
  dock: DockMode;
  /** Count badges (Today, Backlog) in the sidebar. */
  navCounts: boolean;
  /** The view that opens when the app is started without a route in the address. */
  startView: string;
}

/** The view ids that can be a start view (everything that is built, plus Settings is left out). */
export const START_VIEWS = ALL_NAV.filter((n) => !n.phase && n.id !== "settings");
export const FONT_SIZE_RANGE = { min: 12, max: 20 } as const;

export const ACCENTS: Record<Accent, { label: string; swatch: string }> = {
  indigo: { label: "Indigo", swatch: "#5b5bd6" },
  violet: { label: "Violet", swatch: "#7c5cdb" },
  blue: { label: "Ocean", swatch: "#2f7de1" },
  teal: { label: "Teal", swatch: "#12a594" },
  amber: { label: "Amber", swatch: "#d9822b" },
  rose: { label: "Rose", swatch: "#d6407a" },
  green: { label: "Green", swatch: "#1e7d4a" },
  pink: { label: "Pink", swatch: "#c0398a" },
  orange: { label: "Orange", swatch: "#cf4a1c" },
  graphite: { label: "Graphite", swatch: "#5b6472" },
  custom: { label: "Custom", swatch: "#5b5bd6" },
};

export const FONTS: Record<FontChoice, { label: string; stack: string }> = {
  system: { label: "System", stack: `-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, "Helvetica Neue", Arial, sans-serif` },
  inter: { label: "Inter", stack: `"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif` },
  serif: { label: "Serif", stack: `ui-serif, "New York", "Iowan Old Style", Charter, Georgia, serif` },
  mono: { label: "Mono", stack: `ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace` },
};

const KEY = "ppos.appearance";
export const DEFAULTS: Appearance = {
  theme: "dark", accent: "indigo", density: "comfortable", dark: "dusk", light: "classic", season: "off", hemisphere: "auto", decor: "full", snowFront: true, burst: true, display: "auto", celebrations: "on",
  customAccent: "#5b5bd6", font: "inter", fontSize: 0, radius: "default", motion: "system", translucent: true, sidebar: "always", sidebarWidth: "default", dock: "shown", navCounts: true, startView: "today",
};

const LOOK_KEY = "ppos.look";
/** Dusk became the standard look in 0.2.4 (the owner's wish): a browser whose appearance the app had stored before moves to it once. Whatever is chosen afterwards stays. */
export function adoptStandardLook(): void {
  try {
    if (localStorage.getItem(LOOK_KEY)) return;
    localStorage.setItem(LOOK_KEY, "dusk");
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "null") as Record<string, unknown> | null;
    if (!stored || !("startView" in stored)) return; // nothing stored, or not by the app: the defaults apply
    localStorage.setItem(KEY, JSON.stringify({ ...stored, theme: DEFAULTS.theme, dark: DEFAULTS.dark, accent: DEFAULTS.accent, season: DEFAULTS.season }));
  } catch {
    /* storage unavailable or damaged: loadStored falls back to the defaults */
  }
}

// UI preferences only (per browser). Never personal content.
function loadStored(): Appearance {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? sanitizeAppearance(JSON.parse(raw)) : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

/** The sidebar mode and the right dock's mode belong to the active layout; the old stored values stay as they were. */
function withLayout(a: Appearance): Appearance {
  const l = getEffectiveLayout();
  return a.sidebar === l.sidebar.mode && a.dock === l.rightPanel.mode ? a : { ...a, sidebar: l.sidebar.mode, dock: l.rightPanel.mode };
}

export function loadAppearance(): Appearance {
  return withLayout(loadStored());
}

const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);

/** Stored values from an older or hand-edited version (or an imported file): anything unknown falls back to the default. */
export function sanitizeAppearance(input: unknown): Appearance {
  const o = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const d = DEFAULTS;
  const size = typeof o.fontSize === "number" && Number.isFinite(o.fontSize) ? Math.round(o.fontSize) : 0;
  return {
    theme: oneOf(o.theme, ["system", "light", "dark"], d.theme),
    accent: oneOf(o.accent, Object.keys(ACCENTS) as Accent[], d.accent),
    density: oneOf(o.density, ["comfortable", "compact"], d.density),
    dark: typeof o.dark === "string" && o.dark in DARK_PALETTES ? (o.dark as DarkPalette) : d.dark,
    light: typeof o.light === "string" && o.light in LIGHT_PALETTES ? (o.light as LightPalette) : d.light,
    season: o.season === "off" || o.season === "auto" || isSeasonalTheme(o.season as string) ? (o.season as SeasonChoice) : "off",
    hemisphere: o.hemisphere === "north" || o.hemisphere === "south" ? o.hemisphere : "auto",
    // `decorations: false` was the earlier on/off switch
    decor: o.decor === "off" || o.decor === "subtle" || o.decor === "full" ? o.decor : o.decorations === false ? "off" : "full",
    snowFront: o.snowFront !== false,
    burst: o.burst !== false,
    display: oneOf(o.display, ["auto", "compact", "comfortable", "large", "xl"], d.display),
    celebrations: oneOf(o.celebrations, ["on", "subtle", "off"], d.celebrations),
    customAccent: typeof o.customAccent === "string" && /^#[0-9a-f]{6}$/i.test(o.customAccent) ? o.customAccent.toLowerCase() : d.customAccent,
    font: oneOf(o.font, ["system", "inter", "serif", "mono"], d.font),
    fontSize: size >= FONT_SIZE_RANGE.min && size <= FONT_SIZE_RANGE.max ? size : 0,
    radius: oneOf(o.radius, ["sharp", "default", "round"], d.radius),
    motion: oneOf(o.motion, ["system", "reduced", "full"], d.motion),
    translucent: o.translucent !== false,
    sidebar: oneOf(o.sidebar, ["always", "hover", "icons"], d.sidebar),
    sidebarWidth: oneOf(o.sidebarWidth, ["narrow", "default", "wide"], d.sidebarWidth),
    dock: oneOf(o.dock, ["shown", "hover", "hidden"], d.dock),
    navCounts: o.navCounts !== false,
    startView: typeof o.startView === "string" && START_VIEWS.some((n) => n.id === o.startView) ? o.startView : d.startView,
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
  if (season || (!dark && a.light !== "classic") || (dark && (a.dark === "harbor" || a.dark === "ember" || a.dark === "dusk"))) root.dataset.themed = "";
  else delete root.dataset.themed;
  root.dataset.display = a.display;
  root.dataset.font = a.font;
  root.dataset.radius = a.radius;
  root.dataset.motion = a.motion;
  root.dataset.translucent = a.translucent ? "on" : "off";
  if (a.fontSize) root.style.setProperty("--base-size", `${a.fontSize}px`);
  else root.style.removeProperty("--base-size");
  // a custom accent is nudged until white text on it, and the accent as a UI colour, are readable (a seasonal theme keeps its own)
  if (a.accent === "custom" && !season) {
    const c = safeAccent(a.customAccent, dark);
    root.style.setProperty("--accent", c.accent);
    root.style.setProperty("--accent-2", c.accent2);
  } else {
    root.style.removeProperty("--accent");
    root.style.removeProperty("--accent-2");
  }
  const bg = season ? SEASONAL_PALETTES[season][dark ? "dark" : "light"].bg : dark ? DARK_PALETTES[a.dark].bg : LIGHT_PALETTES[a.light].bg;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bg);
}

const listeners = new Set<(a: Appearance) => void>();

export function setAppearance(a: Appearance) {
  const stored = loadStored();
  const cur = withLayout(stored);
  if (a.sidebar !== cur.sidebar || a.dock !== cur.dock) updateActive((l) => ({ ...l, sidebar: { ...l.sidebar, mode: a.sidebar }, rightPanel: { ...l.rightPanel, mode: a.dock } }));
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...a, sidebar: stored.sidebar, dock: stored.dock }));
  } catch {
    /* storage unavailable: still apply for this session */
  }
  const shown = withLayout(a);
  applyAppearance(shown);
  listeners.forEach((l) => l(shown));
}

export function useAppearance(): [Appearance, (patch: Partial<Appearance>) => void] {
  const [value, setValue] = useState(loadAppearance);
  useEffect(() => {
    listeners.add(setValue);
    const offLayout = subscribeLayout(() => setValue(loadAppearance())); // another layout became active
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyAppearance(loadAppearance());
    mq.addEventListener("change", onChange);
    window.addEventListener("focus", onChange); // "Seasonal (auto)": pick up a new day when the tab comes back
    return () => {
      listeners.delete(setValue);
      offLayout();
      mq.removeEventListener("change", onChange);
      window.removeEventListener("focus", onChange);
    };
  }, []);
  return [value, (patch) => setAppearance({ ...value, ...patch })];
}

/** The root font size (px) the Display size choice gives at a viewport width: what "Auto" for Base font size means. */
export function displayBasePx(display: DisplaySize, viewportWidth: number): number {
  if (display === "compact") return 13;
  if (display === "comfortable") return 14;
  if (display === "large") return 16;
  if (display === "xl") return 18;
  // keep in step with the data-display="auto" media queries in styles.css
  return viewportWidth >= 3600 ? 20 : viewportWidth >= 3200 ? 18 : viewportWidth >= 2400 ? 16 : 14;
}
