/** The shortcut modifier for this machine: ⌘ on Apple devices, Ctrl elsewhere. */
export const IS_APPLE = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
export const MOD = IS_APPLE ? "⌘" : "Ctrl";
