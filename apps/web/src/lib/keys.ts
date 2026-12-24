/**
 * How a shortcut is written, read from a key press, shown and refused (B-159, docs/specs/own-shortcuts.md). Pure.
 *
 * A step is "c", "?", "Shift+f" (compared by what is typed), "Mod+k" (Ctrl or ⌘, by what is typed) or "Alt+Shift+KeyV" /
 * "Mod+Alt+Equal" (with Alt: by the physical key). A shortcut is one step, or two separated by a space.
 */

export interface Press {
  key?: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  getModifierState?: (key: string) => boolean;
}

const NOT_A_KEY = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "Dead", "Unidentified", "Process"]);
const PAD: Record<string, string> = { NumpadAdd: "Equal", NumpadSubtract: "Minus", Numpad0: "Digit0" };
const isLetter = (k: string) => k.length === 1 && k.toLowerCase() !== k.toUpperCase();
const join = (...parts: (string | false)[]) => parts.filter(Boolean).join("+");
const nameOf = (key: string) => (key === " " ? "Space" : isLetter(key) ? key.toLowerCase() : key);

/** Every way this press can be meant, the most exact first. Empty for a modifier on its own. */
export function stepsOf(e: Press): string[] {
  const key = e.key ?? "";
  const real = key !== "" && !NOT_A_KEY.has(key);
  if (e.getModifierState?.("AltGraph")) return real && key.length === 1 ? [nameOf(key)] : [];
  const mod = e.ctrlKey || e.metaKey;
  const digit = /^Digit(\d)$/.exec(e.code)?.[1];
  if (e.altKey) {
    if (["Alt", "Control", "Shift", "Meta"].includes(key)) return [];
    const out = e.code ? [join(mod && "Mod", "Alt", e.shiftKey && "Shift", PAD[e.code] ?? e.code)] : [];
    // AltGr is Ctrl+Alt on Windows: "[" typed that way is still "["
    if (e.ctrlKey && !e.metaKey && real && key.length === 1 && !isLetter(key) && !/[0-9 ]/.test(key)) out.push(key);
    return out;
  }
  if (!real) return [];
  const name = nameOf(key);
  const symbol = key.length === 1 && key !== " " && !isLetter(key);
  if (mod) {
    const out: string[] = [];
    if (e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === "Backquote") out.push("Ctrl+Backquote");
    out.push(join("Mod", e.shiftKey && !symbol && "Shift", name));
    if (e.shiftKey && digit) out.push(`Mod+Shift+${digit}`);
    return out;
  }
  if (symbol) return e.shiftKey && digit ? [key, `Shift+${digit}`] : [key];
  return [join(e.shiftKey && "Shift", name)];
}

interface Parts {
  mod: string;
  alt: boolean;
  shift: boolean;
  key: string;
}

export function partsOf(step: string): Parts {
  const m = /^(?:(Mod|Ctrl)\+)?(Alt\+)?(Shift\+)?(.+)$/.exec(step);
  return { mod: m?.[1] ?? "", alt: !!m?.[2], shift: !!m?.[3], key: m?.[4] ?? "" };
}

/** No Ctrl, ⌘ or Alt: this is typing, and never a shortcut while something is being written. */
export const isPlain = (step: string) => {
  const p = partsOf(step);
  return !p.mod && !p.alt;
};

export const stepsIn = (binding: string): string[] => (binding ? binding.split(" ") : []);

const CODE = /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-9]|2[0-4])|Equal|Minus|BracketLeft|BracketRight|Semicolon|Quote|Comma|Period|Slash|Backslash|IntlBackslash|Backquote)$/;
const NAMED = /^(Space|Enter|Tab|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow(Up|Down|Left|Right)|F([1-9]|1[0-9]|2[0-4]))$/;

export function isBinding(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 60) return false;
  const steps = stepsIn(value);
  return (
    steps.length <= 2 &&
    steps.every((s) => {
      const p = partsOf(s);
      if (p.alt) return CODE.test(p.key) || NAMED.test(p.key);
      if (p.mod === "Ctrl") return p.key === "Backquote";
      return p.key.length === 1 ? p.key === p.key.toLowerCase() && p.key !== " " : NAMED.test(p.key);
    })
  );
}

const MOVE = /^(Space|Enter|Tab|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow(Up|Down|Left|Right))$/;

/** Why this cannot be a shortcut (in words for the person), or null when it can. An action's own default is not asked. */
export function refused(binding: string): string | null {
  for (const step of stepsIn(binding)) {
    const { mod, alt, shift, key } = partsOf(step);
    if (MOVE.test(key)) return "the app needs it to move around or to close";
    if (/^F(1|3|5|6|11|12)$/.test(key)) return "the browser uses it";
    const letter = /^Key([A-Z])$/.exec(key)?.[1]?.toLowerCase() ?? key;
    if (mod === "Mod" && !alt) {
      if (!shift && "cvxazy".includes(key)) return "copying, pasting and undo need it";
      if (shift && "zv".includes(key)) return "copying, pasting and undo need it";
      if ("wtnqr".includes(key) || (!shift && (key === "l" || /^[0-9+=-]$/.test(key)))) return "the browser uses it (tabs, windows, reload, zoom)";
      if (shift && "abijkmopy".includes(key)) return "the browser uses it";
    }
    if (mod === "Mod" && alt && !shift && ("tldk".includes(letter) || /^F\d+$/.test(key))) return "the Linux desktop uses it";
    if (!mod && alt) {
      if (key === "F4" || key === "Space") return "the system uses it to close or move windows";
      if (!shift && "def".includes(letter)) return "the browser uses it (address bar and menus)";
      if (shift && "abit".includes(letter)) return "the browser uses it";
    }
  }
  return null;
}

const SIGNS: Record<string, string> = {
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Enter: "↵", Escape: "Esc", Delete: "Del",
  Equal: "=", Minus: "-", BracketLeft: "[", BracketRight: "]", Semicolon: ";", Quote: "'", Comma: ",", Period: ".",
  Slash: "/", Backslash: "\\", IntlBackslash: "<", Backquote: "`",
};

/** For <Keys>: "Ctrl K", "G T", "Alt Shift V"; "" for no key. */
export function keyText(binding: string, apple = false): string {
  if (binding === "Ctrl+Backquote") return "Ctrl + key left of 1";
  return stepsIn(binding)
    .map((step) => {
      const { mod, alt, shift, key } = partsOf(step);
      const bare = key.replace(/^(Key|Digit)(?=.$)/, "");
      const name = SIGNS[bare] ?? (bare.length === 1 ? bare.toUpperCase() : bare);
      return [mod === "Mod" ? (apple ? "⌘" : "Ctrl") : mod, alt && "Alt", shift && "Shift", name].filter(Boolean).join(" ");
    })
    .join(" ");
}
