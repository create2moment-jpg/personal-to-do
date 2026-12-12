import type { SeasonalTheme } from "./season";

export type DecorLevel = "off" | "subtle" | "full";
export type FallKind = "snow" | "petal" | "leaf" | "firefly";

export interface Particle {
  left: number; // % of the width
  top: number; // % of the height (fireflies only; the rest start above the page)
  size: number; // px
  dur: number; // s
  delay: number; // s, negative: already under way when the page opens
  drift: number; // px, sideways travel over the whole fall
  spin: number; // deg
  layer: 1 | 2 | 3; // 1 far (small, slow, faint) ... 3 near (large, fast)
  hue: number; // index into the kind's colours
}

export function fallKind(season: SeasonalTheme, night: boolean): FallKind | null {
  if (season === "winter" || season === "winter-festive") return "snow";
  if (season === "spring") return "petal";
  if (season === "autumn") return "leaf";
  return night ? "firefly" : null; // summer: fireflies at dusk only, the sun glow is a static touch
}

const COUNTS: Record<FallKind, Record<Exclude<DecorLevel, "off">, number>> = {
  snow: { full: 54, subtle: 18 },
  petal: { full: 22, subtle: 8 },
  leaf: { full: 18, subtle: 7 },
  firefly: { full: 9, subtle: 0 },
};

/** The same particles every time (no randomness in render): three depth layers, varied sizes, speeds and drift. */
export interface ParticleOptions {
  /** Snow that falls in front of the content: smaller flakes (near layer at most 0.55rem) and a count of your own. */
  front?: boolean;
  count?: number;
}

/** How many flakes fall in front of the content: about 45 at 1440x900, scaled by the viewport area, 24 to 70. */
export function frontCount(width: number, height: number): number {
  return Math.min(70, Math.max(24, Math.round((45 * width * height) / (1440 * 900))));
}

export function particles(kind: FallKind, level: DecorLevel, opts: ParticleOptions = {}): Particle[] {
  if (level === "off") return [];
  const n = opts.count ?? COUNTS[kind][level];
  return Array.from({ length: n }, (_, i) => {
    const layer = (i % 3 === 0 ? 1 : i % 3 === 1 ? 2 : 3) as 1 | 2 | 3;
    const k = (i * 37) % 100; // a cheap, stable scatter
    const f = kind === "snow" ? (opts.front ? { size: [2.2, 3.6, 5.6], dur: [46, 30, 19] } : { size: [2.5, 4.5, 8], dur: [46, 30, 19] }) : kind === "firefly" ? { size: [3, 4, 5], dur: [14, 11, 9] } : { size: [9, 12, 16], dur: [40, 30, 22] };
    return {
      left: 2 + ((k * 0.96 + i * 7.3) % 96),
      top: kind === "firefly" ? 45 + ((i * 13) % 45) : 0,
      size: f.size[layer - 1]! + (i % 4) * (opts.front ? (layer === 3 ? 0.55 : 0.3) : layer === 3 ? 0.8 : 0.4),
      dur: f.dur[layer - 1]! + (i % 5) * 2,
      delay: -((i * 3.7) % f.dur[layer - 1]!) - (i % 3),
      drift: (i % 2 ? 1 : -1) * (12 + layer * 10 + (i % 4) * 6),
      spin: (i % 2 ? 1 : -1) * (120 + (i % 5) * 70),
      layer,
      hue: i % 4,
    };
  });
}
