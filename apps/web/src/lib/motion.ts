/** Whether to skip animation: the Motion setting (Settings → Appearance) first, then the operating system. */
export function reducedMotion(): boolean {
  const m = document.documentElement.dataset.motion;
  if (m === "reduced") return true;
  if (m === "full") return false;
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}
