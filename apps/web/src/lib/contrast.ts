/** WCAG contrast helpers (no React): pick text that stays readable on a colour somebody chose. */
const channel = (c: number) => {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
/** Relative luminance of "#rrggbb" (anything else counts as mid-grey). */
export function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 0.2;
  const n = parseInt(m[1]!, 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}
export const contrastRatio = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
/** White, near-black or (for the mid-tones where neither reaches 4.5:1) black: always at least AA on `background`. */
export const readableOn = (background: string) => {
  if (contrastRatio("#ffffff", background) >= 4.5) return "#ffffff";
  return contrastRatio("#18181a", background) >= 4.5 ? "#18181a" : "#000000";
};

const toHex = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");
/** `share` of `a` mixed with the rest of `b`, both "#rrggbb". */
export function mixHex(a: string, b: string, share: number): string {
  const pa = /^#?([0-9a-f]{6})$/i.exec(a.trim());
  const pb = /^#?([0-9a-f]{6})$/i.exec(b.trim());
  if (!pa || !pb) return a;
  const x = parseInt(pa[1]!, 16);
  const y = parseInt(pb[1]!, 16);
  const ch = (shift: number) => ((x >> shift) & 255) * share + ((y >> shift) & 255) * (1 - share);
  return `#${toHex(ch(16))}${toHex(ch(8))}${toHex(ch(0))}`;
}

/**
 * A colour somebody picked, made safe as the app's accent: white text on it (the primary button) reaches 4.5:1 and, in
 * dark mode, the accent as a UI colour reaches 3:1 on the dark surface. Too light colours are darkened toward black; in
 * dark mode too dark ones are lifted only as far as both limits allow. `accent2` is the hover / pressed shade.
 */
export function safeAccent(hex: string, dark: boolean): { accent: string; accent2: string } {
  let c = /^#[0-9a-f]{6}$/i.test(hex) ? hex.toLowerCase() : "#5b5bd6";
  for (let i = 0; i < 40 && contrastRatio("#ffffff", c) < 4.5; i++) c = mixHex(c, "#000000", 0.92);
  if (dark) {
    for (let i = 0; i < 40 && contrastRatio(c, "#161618") < 3 && contrastRatio("#ffffff", mixHex(c, "#ffffff", 0.9)) >= 4.5; i++) c = mixHex(c, "#ffffff", 0.9);
  }
  return { accent: c, accent2: dark ? mixHex(c, "#ffffff", 0.8) : mixHex(c, "#000000", 0.82) };
}
