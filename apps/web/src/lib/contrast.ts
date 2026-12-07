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
