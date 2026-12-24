/**
 * The owner's keys over the list of actions (B-159): what is bound now, whether a key press is an action, what clashes.
 * Kept in the workspace settings (`shortcuts`); a copy stays in this browser so the keys work before the settings are here.
 */
import { useSyncExternalStore } from "react";
import { ACTION, ACTIONS, type Action, FIXED_KEYS, type Scope } from "./actions";
import { isBinding, isPlain, keyText, refused, stepsIn, stepsOf } from "./keys";
import { comboLabel } from "./layoutKeys";
import { IS_APPLE } from "./platform";

export type Overrides = Record<string, string>;

const CACHE = "ppos.shortcuts.v1";
/** The second key of a two-step shortcut comes within this. */
export const CHORD_MS = 900;

function cached(): Overrides {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(CACHE) ?? "{}");
    return raw && typeof raw === "object" ? (raw as Overrides) : {};
  } catch {
    return {};
  }
}

let overrides: Overrides = cached();
let version = 0;
const listeners = new Set<() => void>();

export function setOverrides(next: unknown) {
  const value = next && typeof next === "object" && !Array.isArray(next) ? (next as Overrides) : {};
  if (JSON.stringify(value) === JSON.stringify(overrides)) return;
  overrides = value;
  version++;
  try {
    localStorage.setItem(CACHE, JSON.stringify(value));
  } catch {
    /* private window or full: the settings bring them again */
  }
  listeners.forEach((l) => l());
}

/** Redraws the caller when the owner's keys change. */
export function useKeymap(): number {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => version,
  );
}

/** The owner's key for this action, or null when there is none that can be used (damaged, unknown, refused: the default). */
function ownKey(a: Action): string | null {
  const own: unknown = Object.hasOwn(overrides, a.id) ? overrides[a.id] : null;
  if (!isBinding(own)) return null;
  return own !== "" && !a.keys.includes(own) && refused(own) ? null : own;
}

export const isChanged = (id: string) => {
  const a = ACTION.get(id);
  return !!a && ownKey(a) !== null && ownKey(a) !== (a.keys[0] ?? "");
};

/** Every key the action answers to now. */
export function keysOf(id: string): string[] {
  const a = ACTION.get(id);
  if (!a) return [];
  const own = ownKey(a);
  if (own === null || own === a.keys[0]) return a.keys;
  return own ? [own] : [];
}

/** The key to show for an action ("" for none). */
export const bindingOf = (id: string) => keysOf(id)[0] ?? "";
export const keyLabel = (id: string) => keyText(bindingOf(id), IS_APPLE);
/** For a tooltip: " (G T)", or nothing when the action has no key. */
export const keyHint = (id: string) => (bindingOf(id) ? ` (${keyLabel(id)})` : "");

/* ---------------- key presses */

const before = new WeakMap<Event, string[]>();
let last: { steps: string[]; at: number } | null = null;
const writing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;
/** A field or the editor. By what it is, not by `instanceof`: the small window is another realm. */
export const isTypingTarget = (el: EventTarget | null) => {
  const x = el as Partial<HTMLElement> | null;
  return !!x && (!!x.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(x.tagName ?? ""));
};

function note(e: KeyboardEvent) {
  const steps = stepsOf(e);
  if (!steps.length) return; // a modifier on its own does not break a two-step key
  if (last && Date.now() - last.at < CHORD_MS) before.set(e, last.steps);
  last = writing(e) || isTypingTarget(e.target) ? null : { steps, at: Date.now() };
}
if (typeof window !== "undefined") window.addEventListener("keydown", note, true);

/** Forget a first key already pressed (after it was used). */
export const endChord = () => void (last = null);

const boundIn = (scope: Scope, step: string) => ACTIONS.some((a) => a.scope === scope && keysOf(a.id).includes(step));

let recording = false;
/** While a new key is being recorded in Settings, no key is an action. */
export const setRecording = (on: boolean) => void (recording = on);

/** Is this key press that action? A key without Ctrl, ⌘ or Alt is not while something is being written. */
export function pressed(e: KeyboardEvent, id: string): boolean {
  const a = ACTION.get(id);
  if (!a || recording || writing(e)) return false;
  const now = stepsOf(e);
  // Shift with a letter still means the letter, unless Shift + it is a key of its own here
  const shifted = /^Shift\+(.)$/.exec(now[0] ?? "");
  if (shifted && !boundIn(a.scope, now[0]!)) now.push(shifted[1]!);
  return keysOf(id).some((binding) => {
    const steps = stepsIn(binding);
    const end = steps[steps.length - 1]!;
    if (!now.includes(end)) return false;
    if (isPlain(end) && isTypingTarget(e.target)) return false;
    return steps.length === 1 || !!before.get(e)?.includes(steps[0]!);
  });
}

/** Is this press the first (or only) step of one of these? */
export const startsAny = (e: KeyboardEvent, ids: string[]) => {
  const now = stepsOf(e);
  return ids.some((id) => keysOf(id).some((b) => now.includes(stepsIn(b)[0]!)));
};

/** The "go to" or command action this press completes: two-step ones first, so "g c" is not also "c". */
export function appAction(e: KeyboardEvent, among: (a: Action) => boolean): Action | undefined {
  const hits = ACTIONS.filter((a) => a.scope === "app" && among(a) && pressed(e, a.id));
  return hits.find((a) => stepsIn(bindingOf(a.id)).length > 1) ?? hits[0];
}

/* ---------------- conflicts */

const UNDER_APP: Scope[] = ["app", "editor", "capture", "task", "notes-list", "board", "vault", "settings", "project"];
// a project's page shows task cards, so its keys and theirs meet
const overlap = (a: Scope, b: Scope) => a === b || (a === "project" && b === "task") || (a === "task" && b === "project") || (a === "app" && UNDER_APP.includes(b)) || (b === "app" && UNDER_APP.includes(a));

const clashes = (a: string, b: string) => {
  const [x, y] = [stepsIn(a), stepsIn(b)];
  return x.length > 0 && y.length > 0 && x.slice(0, Math.min(x.length, y.length)).every((s, i) => s === y[i]);
};

export interface Clash {
  /** "action": it can be swapped or taken. "fixed" and "layout": choose another key. */
  kind: "action" | "fixed" | "layout";
  id: string;
  label: string;
}

/** Layout shortcuts as keys of this list, with their names. */
export interface LayoutKey {
  name: string;
  combo: string;
}
const fromCombo = (combo: string) => combo.replace(/^(Ctrl|Meta)\+/, "Mod+");

/** What else would answer to `binding`, if the action `id` were given it. */
export function clashesOf(id: string, binding: string, layouts: readonly LayoutKey[] = []): Clash[] {
  const a = ACTION.get(id);
  if (!a || !binding) return [];
  const isDefault = a.keys.includes(binding);
  const out: Clash[] = [];
  for (const o of ACTIONS) {
    if (o.id === id || !overlap(a.scope, o.scope)) continue;
    // keys the app comes with that share a place on purpose are not a clash
    if (keysOf(o.id).some((k) => clashes(binding, k) && !(isDefault && o.keys.includes(k)))) out.push({ kind: "action", id: o.id, label: o.label });
  }
  if (isDefault) return out;
  for (const f of FIXED_KEYS) if (overlap(a.scope, f.scope) && f.keys.some((k) => clashes(binding, k))) out.push({ kind: "fixed", id: f.label, label: f.label });
  if (overlap(a.scope, "app")) for (const l of layouts) if (clashes(binding, fromCombo(l.combo))) out.push({ kind: "layout", id: l.name, label: `Layout: ${l.name}` });
  return out;
}

/** For the Layouts page: the action that already has this layout combination, or null. */
export function actionWithCombo(combo: string): string | null {
  const binding = fromCombo(combo);
  const a = ACTIONS.find((x) => overlap(x.scope, "app") && keysOf(x.id).some((k) => clashes(binding, k)));
  return a ? `${comboLabel(combo, IS_APPLE)} is the shortcut of “${a.label}”. Change it under Shortcuts first.` : null;
}

/** What to send to the server to give `id` the key `binding`: null puts an entry back to the default. */
export function changeTo(id: string, binding: string): Record<string, string | null> {
  return { [id]: binding === (ACTION.get(id)?.keys[0] ?? "") ? null : binding };
}
