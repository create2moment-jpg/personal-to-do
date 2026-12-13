/** Estimate steps for the +/- buttons: whole steps, 0 means "no estimate", at most 8 hours. */
export const MAX_ESTIMATE = 480;
export const STEPS = [5, 10, 15, 30] as const;
export type EstimateStep = (typeof STEPS)[number];

export const sanitizeStep = (v: unknown): EstimateStep => (STEPS.includes(v as EstimateStep) ? (v as EstimateStep) : 15);

/**
 * The estimate after one click of + (dir 1) or - (dir -1). From "no estimate" a + goes to one step and a - stays; a value
 * that is not on the grid snaps to the next step in that direction (37 + 15 -> 45, 37 - 15 -> 30). null = no estimate.
 */
export function stepEstimate(current: number | null, dir: 1 | -1, step: number): number | null {
  const cur = current ?? 0;
  if (cur >= MAX_ESTIMATE && dir === 1) return current; // already at (or above) the most: + never lowers it
  const next = dir === 1 ? (Math.floor(cur / step) + 1) * step : (Math.ceil(cur / step) - 1) * step;
  const clamped = Math.max(0, Math.min(MAX_ESTIMATE - (MAX_ESTIMATE % step), next));
  return clamped === 0 ? null : clamped;
}
