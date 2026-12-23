/**
 * What quick capture has sent and not heard back about (B-148): the box is empty again at once, so when the page is
 * closed before the answer came, the text is only here. The next start offers it again, with the key it was sent with:
 * when it had arrived after all, sending it once more makes nothing twice. It is forgotten when it was saved, or when
 * the person throws it away.
 */
import { holdTab, tabAlive } from "./boardSync";
import { randomId } from "./noteSaver";

const PREFIX = "ppos:capture:";
const PAGE = `c${randomId()}`;

export interface Kept {
  text: string;
  key: string;
  /** Your own words, when your local AI rewrote the line. */
  own?: string | null;
}

export function keep(line: Kept) {
  holdTab(PAGE);
  try {
    window.localStorage.setItem(PREFIX + line.key, JSON.stringify({ text: line.text, key: line.key, own: line.own ?? null, page: PAGE }));
  } catch {
    /* storage blocked: closing the page asks first while it is sent */
  }
}

export function isKept(key: string): boolean {
  try {
    return window.localStorage.getItem(PREFIX + key) !== null;
  } catch {
    return false;
  }
}

export function forget(key: string) {
  try {
    window.localStorage.removeItem(PREFIX + key);
  } catch {
    /* see above */
  }
}

/** What pages that are gone could not finish. This page takes it over, so it is offered here only. */
export async function orphans(alive: (page: string) => Promise<boolean> = tabAlive): Promise<Kept[]> {
  const found: Kept[] = [];
  let keys: string[] = [];
  try {
    keys = Object.keys(window.localStorage).filter((k) => k.startsWith(PREFIX));
  } catch {
    return found;
  }
  for (const key of keys) {
    const read = () => JSON.parse(window.localStorage.getItem(key) ?? "null") as (Kept & { page: string }) | null;
    try {
      const first = read();
      if (!first || first.page === PAGE || (await alive(first.page))) continue;
      const line = read(); // another window may have been first
      if (!line || line.page !== first.page || !line.text) continue;
      keep(line);
      found.push({ text: line.text, key: line.key, own: line.own });
    } catch {
      /* unreadable: nothing to offer */
    }
  }
  return found;
}
