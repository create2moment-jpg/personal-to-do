import { useEffect, useState } from "react";
import { BESIDE_KEY } from "../components/notesSplit";

/**
 * Small per-view conveniences that live in localStorage under keys of their own (the Today "Getting started" card, the board
 * minimap, the Notes "beside" pane, the Prompt Book two-page spread). Settings shows them; the views keep reading the keys.
 * Every read and write is guarded: storage can be blocked.
 */
export interface MiscPrefs {
  /** The Getting started card on Today may show (it hides itself for good once dismissed). */
  gettingStarted: boolean;
  /** The minimap on the board canvas. */
  minimap: boolean;
  /** Smart drawing on boards: off until the owner turns it on. */
  smart: boolean;
  /** Prompt Book: two pages side by side on a wide screen. */
  spread: boolean;
  /** The note remembered for the "Open beside" pane of Notes; null = none. */
  beside: string | null;
  /** Speaking: the words are shown to be checked first, instead of going in at once. */
  voiceShowFirst: boolean;
  /** Speaking: the microphone of the whole app (dock, phone bar) is shown. */
  voiceButton: boolean;
}

export const MISC_KEYS = { gettingStarted: "ppos.gettingStarted.dismissed", minimap: "ppos-board-minimap", smart: "ppos-board-smart", spread: "ppos.bookSpread", beside: BESIDE_KEY, voiceShowFirst: "ppos.voice.showFirst", voiceButton: "ppos.voice.button" } as const;
export const DEFAULT_MISC: MiscPrefs = { gettingStarted: true, minimap: true, smart: false, spread: true, beside: null, voiceShowFirst: false, voiceButton: true };
const EVENT = "ppos-misc-changed";

type Getter = (key: string) => string | null;
const safeGet: Getter = (k) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};

/** Pure: the preferences as a set of stored strings says. */
export function parseMisc(get: Getter): MiscPrefs {
  const beside = get(MISC_KEYS.beside);
  return {
    gettingStarted: get(MISC_KEYS.gettingStarted) !== "1",
    minimap: get(MISC_KEYS.minimap) !== "0",
    smart: get(MISC_KEYS.smart) === "1",
    spread: get(MISC_KEYS.spread) !== "off",
    beside: beside && /^[\w-]{1,80}$/.test(beside) ? beside : null,
    voiceShowFirst: get(MISC_KEYS.voiceShowFirst) === "1",
    voiceButton: get(MISC_KEYS.voiceButton) !== "0",
  };
}

/** Pure: the stored strings (null = key absent) for a set of preferences. */
export function serializeMisc(m: MiscPrefs): Record<keyof typeof MISC_KEYS, string | null> {
  return {
    gettingStarted: m.gettingStarted ? null : "1",
    minimap: m.minimap ? null : "0",
    smart: m.smart ? "1" : null,
    spread: m.spread ? null : "off",
    beside: m.beside && /^[\w-]{1,80}$/.test(m.beside) ? m.beside : null,
    voiceShowFirst: m.voiceShowFirst ? "1" : null,
    voiceButton: m.voiceButton ? null : "0",
  };
}

export const loadMisc = (): MiscPrefs => parseMisc(safeGet);

export function setMisc(patch: Partial<MiscPrefs>) {
  const next = { ...loadMisc(), ...patch };
  const raw = serializeMisc(next);
  for (const k of Object.keys(MISC_KEYS) as (keyof typeof MISC_KEYS)[]) {
    try {
      if (raw[k] === null) localStorage.removeItem(MISC_KEYS[k]);
      else localStorage.setItem(MISC_KEYS[k], raw[k]!);
    } catch {
      /* storage blocked: not remembered */
    }
  }
  window.dispatchEvent(new Event(EVENT));
}

export const MISC_EVENT = EVENT;

export function useMiscPrefs(): MiscPrefs {
  const [m, setM] = useState(loadMisc);
  useEffect(() => {
    const f = () => setM(loadMisc());
    window.addEventListener(MISC_EVENT, f);
    return () => window.removeEventListener(MISC_EVENT, f);
  }, []);
  return m;
}
