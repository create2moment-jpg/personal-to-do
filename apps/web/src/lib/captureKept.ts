/**
 * What quick capture has sent and not heard back about (B-148): the box is empty again at once, so when the page is
 * closed before the answer came, the text is only here. The next start offers it again, with the key it was sent with:
 * when it had arrived after all, sending it once more makes nothing twice. It is forgotten when it was saved, or when
 * the person throws it away. It belongs to one workspace and is offered only there.
 */
import { holdTab, tabAlive } from "./boardSync";
import { randomId } from "./noteSaver";
import { isRestoredError } from "./restoreGuard";

const PREFIX = "ppos:capture:";
const PAGE = `c${randomId()}`;

export interface Kept {
  text: string;
  key: string;
  /** Your own words, when your local AI rewrote the line. */
  own?: string | null;
  /** Or when it was written from what you said (dates read out of spoken words). */
  spoken?: boolean;
  /** A line for a note, and that note once the server has named it (null: it was to be made). */
  note?: boolean;
  note_id?: string | null;
  /** The server refused it: surely not saved. */
  refused?: boolean;
  /** In memory only: the note is locked, so the words leave the screen when the lock closes. */
  secret?: boolean;
}

type Stored = Kept & { page: string; ws?: string };
let workspace = "";
/** Which data this page shows: said once it is known, and written on what was kept before that. */
export function setWorkspace(id: string) {
  workspace = id;
  for (const { at, line } of stored()) if (line.page === PAGE && !line.ws) put(at, { ...line, ws: id });
}

function put(at: string, line: Stored) {
  try {
    window.localStorage.setItem(at, JSON.stringify(line));
  } catch {
    /* storage blocked: closing the page asks first while it is sent */
  }
}
function read(at: string): Stored | null {
  try {
    return JSON.parse(window.localStorage.getItem(at) ?? "null") as Stored | null;
  } catch {
    return null; // unreadable: left alone
  }
}
/** Everything kept for this workspace. */
function stored(): { at: string; line: Stored }[] {
  let keys: string[] = [];
  try {
    keys = Object.keys(window.localStorage).filter((k) => k.startsWith(PREFIX));
  } catch {
    return [];
  }
  return keys.flatMap((at) => {
    const line = read(at);
    return line?.text && (!line.ws || !workspace || line.ws === workspace) ? [{ at, line }] : [];
  });
}
const bare = ({ text, key, own, spoken, note, note_id, refused }: Kept): Kept => ({ text, key, own: own ?? null, ...(spoken ? { spoken } : {}), ...(note ? { note, note_id } : {}), ...(refused ? { refused } : {}) });
/** The lines for notes that are kept here, of every page. */
export const keptLines = (): Kept[] => stored().flatMap(({ line }) => (line.note ? [bare(line)] : []));

export function keep(line: Kept) {
  holdTab(PAGE);
  put(PREFIX + line.key, { ...bare(line), page: PAGE, ws: workspace });
}

/** Lines of which some try may have arrived. */
const unclear = new Set<string>();

/** It is sent now: until the answer comes nobody knows. */
export function sending(line: Kept) {
  line.refused = false;
  if (isKept(line.key)) keep(line);
}

/** The try failed with `e`. */
export function notSent(line: Kept, e: unknown) {
  if (!isRestoredError(e)) unclear.add(line.key);
  else if (!unclear.has(line.key)) {
    line.refused = true;
    if (isKept(line.key)) keep(line); // a line for a locked note is in memory only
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
  for (const { at, line: first } of stored()) {
    if (first.page === PAGE || (await alive(first.page))) continue;
    const line = read(at); // another window may have been first
    if (!line || line.page !== first.page) continue;
    put(at, { ...line, page: PAGE });
    if (!line.refused) unclear.add(line.key);
    found.push(bare(line));
  }
  return found;
}
