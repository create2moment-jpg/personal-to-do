import { useSyncExternalStore } from "react";
import { apiFetch } from "./bind";
import { friendlyMessage } from "./errors";
import type { RecoveryDone, RecoveryInfo, RecoveryOffer } from "./vaultRecovery";

/**
 * The password vault in this window (docs/specs/vault.md, "Binding for the screens").
 *
 * Everything here lives in the memory of this page and nowhere else: not in the query cache, not in browser storage,
 * not in the address. A lock (here, in another window, by time, or a 423 answer) drops it all at once; only what was
 * typed and not saved stays, out of sight, until the vault is unlocked again or the window closes.
 */

export type EntryKind = "login" | "key" | "note";

export interface VaultVersion {
  name: string;
  number: number;
  saved_at: string | null;
  size: number;
  readable: boolean;
  intact: boolean;
  saved_here: boolean;
  current: boolean;
}
/** The copy in a private Git repository, as the server tells it with every status. The address is never sent back. */
export interface SyncState {
  state: "off" | "paused" | "running" | "synced" | "pending" | "waiting" | "problem";
  reason: string | null;
  message: string | null;
  kind: "ssh" | "https" | "folder" | null;
  public: boolean | null;
  last_ok: string | null;
  /** Entries where the last merge kept two versions of a value. */
  both_changed: string[];
  /** Something to know although it went well, until it was seen. */
  notice: string | null;
}
/** What "Test the connection" found. */
export interface SyncFound {
  found: "empty" | "vault";
  same: boolean;
  kind: "ssh" | "https" | "folder";
  public: boolean | null;
  /** `own`: long enough, but made up by a person: it needs a yes of its own, with `own_warning`. */
  passphrase: "strong" | "own" | "weak";
  own_warning: string | null;
  warnings: string[];
}
export interface VaultStatus {
  state: "none" | "locked" | "unlocked" | "versions_only";
  this_window: boolean;
  seconds_left: number | null;
  idle_minutes: number | null;
  idle_choices: number[];
  revision: number | null;
  weak: boolean;
  versions: VaultVersion[];
  sync: SyncState;
  /** This computer has a recovery file: "Forgot your passphrase?" can be offered. */
  recovery: boolean;
}
export interface EntrySummary {
  id: string;
  kind: EntryKind;
  revision: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  title: string;
  username: string;
  url: string;
  has_secret: boolean;
  has_notes: boolean;
}
export interface EntryField {
  id: string;
  name: string;
  hidden: boolean;
  /** null: hidden, and not sent. In a draft: keep the value the vault has. */
  value: string | null;
}
export interface EntryDetail extends EntrySummary {
  fields: EntryField[];
  /** Oldest first. `replaced`: what was different in it (the name only for a field), never a value. */
  old: { revision: number; replaced_at: string; replaced: { what: string; name: string }[] }[];
}

/** What can be typed. `secret` and `notes` null: not changed (the window never received them). */
export interface EntryValues {
  title: string;
  username: string;
  secret: string | null;
  url: string;
  notes: string | null;
  fields: EntryField[];
}
export interface Draft {
  id: string;
  kind: EntryKind;
  isNew: boolean;
  revision: number;
  base: EntryValues;
  values: EntryValues;
  state: "editing" | "saving" | "failed" | "conflict";
  error: string;
  /** After a 409: the entry as it is in the vault now. */
  theirs: EntryDetail | null;
}
/** The one value on the screen. */
export interface Shown {
  id: string;
  what: string; // secret | notes | field:<id>
  value: string;
  /** Set for a value from the history of the entry. */
  revision?: number;
}
export interface Clip {
  /** What was copied, never the value itself. */
  label: string;
  until: number;
  /** `cleared`: said for a moment, only after `away`. `pending`: the time is up, but the browser did not let the page clear it. */
  state: "counting" | "pending" | "cleared";
  /** Another program was in front since: something else may have been copied there. */
  away?: boolean;
}

export interface Generated {
  value: string;
  bits: number;
}
export interface GeneratorChoice {
  kind: "words" | "password";
  words: number;
  separator: string;
  length: number;
  groups: string[];
  avoid_look_alikes: boolean;
}
export interface VersionList {
  versions: VaultVersion[];
  total_size: number;
  /** Where the vault file is, for the recovery sheet. */
  file: string;
}

export interface VaultSnapshot {
  status: VaultStatus | null;
  /** The vault cannot be used here at all (no paired browser, network use, ...). */
  refused: string;
  open: boolean;
  /** When this window locks (ms). */
  deadline: number;
  entries: EntrySummary[] | null;
  /** The list could not be loaded. */
  problem: string;
  deleted: EntrySummary[] | null;
  selected: string | null;
  detail: EntryDetail | null;
  shown: Shown | null;
  drafts: Record<string, Draft>;
  clip: Clip | null;
  /** After a new passphrase: which one is valid now. Stays on the screen after a lock. */
  changed: "open" | "locked" | "theirs" | null;
  /** From the command menu: start a new entry once the vault is open. */
  wanted: "new" | null;
}

export class VaultError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryAfter = 0,
    public needsMb = 0,
    /** Why the other place of the sync could not be used. */
    public reason = "",
  ) {
    super(message);
  }
}
/** The answer belongs to a session that ended meanwhile: nobody may see it any more. */
export class VaultLocked extends VaultError {
  constructor() {
    super(423, "LockedError", "The vault is locked.");
  }
}

export interface VaultDeps {
  fetch: (path: string, init: RequestInit) => Promise<Response>;
  now: () => number;
  wait: (ms: number) => Promise<void>;
  /** Tell the other windows of this browser. The message never holds anything but the word. */
  announce: (word: "locked" | "changed") => void;
  writeClipboard: (text: string) => Promise<void>;
  hasFocus: () => boolean;
}

export const CLIP_SECONDS = 30;
const PREFIX = "/api/secrets-vault";

export const initialSnapshot: VaultSnapshot = {
  status: null, refused: "", open: false, deadline: 0, entries: null, problem: "", deleted: null, selected: null, detail: null, shown: null,
  drafts: {}, clip: null, changed: null, wanted: null,
}; // prettier-ignore

/** Only http and https, never with a name and password in it. Without a scheme: https. */
export function safeUrl(text: string): string | null {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  try {
    const u = new URL(t.includes("://") ? t : `https://${t}`);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.username || u.password || !u.hostname) return null;
    return u.href;
  } catch {
    return null;
  }
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Titles and addresses. All words must be found; titles that start with the text come first. */
export function searchEntries(entries: EntrySummary[], query: string): EntrySummary[] {
  const byTitle = [...entries].sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
  const q = fold(query.trim());
  if (!q) return byTitle;
  const words = q.split(/\s+/);
  const hits = byTitle.filter((e) => {
    const hay = `${fold(e.title)} ${fold(e.url)}`;
    return words.every((w) => hay.includes(w));
  });
  const rank = (e: EntrySummary) => (fold(e.title).startsWith(q) ? 0 : fold(e.title).includes(q) ? 1 : 2);
  return hits.sort((a, b) => rank(a) - rank(b)); // stable: by title within a rank
}

const sameFields = (a: EntryField[], b: EntryField[]) => JSON.stringify(a) === JSON.stringify(b);

/** Only what changed: a value this window never received is never sent as blank. */
export function changesOf(d: Draft): Partial<EntryValues> {
  const out: Partial<EntryValues> = {};
  for (const k of ["title", "username", "url"] as const) if (d.values[k] !== d.base[k]) out[k] = d.values[k];
  for (const k of ["secret", "notes"] as const) if (d.values[k] !== null && d.values[k] !== d.base[k]) out[k] = d.values[k];
  if (!sameFields(d.values.fields, d.base.fields)) out.fields = d.values.fields;
  return out;
}
/** After a conflict: what I changed in my fields goes on top of what is there now, field by field. A field the other side added stays. */
export function mergeFields(base: EntryField[], mine: EntryField[], theirs: EntryField[]): EntryField[] {
  const by = (list: EntryField[], id: string) => list.find((f) => f.id === id);
  const out: EntryField[] = [];
  for (const t of theirs) {
    const [b, m] = [by(base, t.id), by(mine, t.id)];
    if (!m) {
      if (!b || !sameFields([b], [t])) out.push(t); // new there, or changed there: my removing it was about the old one
      continue;
    }
    out.push({ id: t.id, name: m.name !== b?.name ? m.name : t.name, hidden: m.hidden !== b?.hidden ? m.hidden : t.hidden, value: m.value !== b?.value ? m.value : t.value });
  }
  for (const m of mine) {
    if (by(theirs, m.id)) continue;
    const b = by(base, m.id);
    if (m.value !== null && (!b || !sameFields([b], [m]))) out.push(m); // new here, or changed here and removed there
  }
  return out;
}
const sameChanges = (a: Draft, b: Draft) => JSON.stringify(changesOf(a)) === JSON.stringify(changesOf(b));
export const isDirty = (d: Draft) => Object.keys(changesOf(d)).length > 0;

const newId = () => crypto.randomUUID();
const blank = (): EntryValues => ({ title: "", username: "", secret: "", url: "", notes: "", fields: [] });

export class VaultStore {
  private snap: VaultSnapshot = initialSnapshot;
  private token: string | null = null;
  /** Goes up with every lock and unlock: an answer from before is dropped. */
  private epoch = 0;
  private reading = 0;
  private revealing = 0;
  private copying = 0;
  private changing = false;
  /** Another window saved: the list is read again at the next key or click, not by itself. */
  private stale = false;
  private ticked = 0;
  private typed = 0;
  private listeners = new Set<() => void>();
  constructor(private deps: VaultDeps) {}

  get = () => this.snap;
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  private set(part: Partial<VaultSnapshot>) {
    this.snap = { ...this.snap, ...part };
    this.listeners.forEach((l) => l());
  }

  // ---- talking to the server
  private async call<T>(method: "GET" | "POST", path: string, body?: unknown, session = true): Promise<T> {
    const epoch = this.epoch;
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.token) headers["X-PPOS-Vault"] = this.token;
    for (;;) {
      const asked = this.deps.now();
      let res: Response;
      try {
        res = await this.deps.fetch(PREFIX + path, { method, headers, cache: "no-store", body: body === undefined ? undefined : JSON.stringify(body) });
      } catch (e) {
        throw new VaultError(0, "Network", friendlyMessage(e instanceof Error ? e.message : String(e)));
      }
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const current = epoch === this.epoch;
      if (res.ok) {
        // every call with a session counts as use, only `status` does not
        if (session && current && this.snap.open && this.snap.status?.idle_minutes) this.set({ deadline: asked + this.snap.status.idle_minutes * 60_000 });
        return data as T;
      }
      const code = String(data.error ?? data.code ?? "");
      if (code === "VaultBusyError") {
        if (session && !current) throw new VaultLocked();
        await this.deps.wait(Number(data.retry_after ?? 1) * 1000); // another slow call is running: not an error, just a moment
        if (session && epoch !== this.epoch) throw new VaultLocked();
        continue;
      }
      if (res.status === 423 && code !== "VaultNeedsCurrentError") {
        if (current) this.lockHere(true);
        throw new VaultLocked();
      }
      const detail = typeof data.detail === "string" ? data.detail : res.statusText;
      throw new VaultError(res.status, code, friendlyMessage(detail), Number(data.retry_after ?? 0), Number(data.needs_mb ?? 0), String(data.reason ?? ""));
    }
  }

  /** The only call that may run by itself: it does not extend the idle time. */
  async refreshStatus(): Promise<void> {
    if (this.changing) return;
    const epoch = this.epoch;
    try {
      this.takeStatus(await this.call<VaultStatus>("GET", "/status", undefined, false), epoch);
    } catch (e) {
      if (e instanceof VaultError && e.status === 403) this.set({ refused: e.message });
      else if (!this.snap.status) throw e;
    }
  }
  private takeStatus(status: VaultStatus, epoch: number) {
    if (epoch !== this.epoch) return;
    if (this.snap.open && !(status.state === "unlocked" && status.this_window)) {
      this.lockHere(status.state !== "unlocked"); // still open in another window: only this one lost its session
      this.set({ status });
      return;
    }
    if (this.snap.open && this.snap.status && status.revision !== this.snap.status.revision) this.stale = true;
    this.set({ status, refused: "", ...(this.snap.open && status.seconds_left !== null ? { deadline: this.deps.now() + status.seconds_left * 1000 } : {}) });
  }

  // ---- open and close
  async suggest(): Promise<string> {
    return (await this.call<{ suggested: string }>("POST", "/create", { suggest: true }, false)).suggested;
  }
  async create(passphrase: string): Promise<void> {
    await this.enter("/create", { passphrase });
  }
  async unlock(passphrase: string, opts: { version?: string; open_anyway?: boolean } = {}): Promise<void> {
    await this.enter("/unlock", { passphrase, ...opts });
  }
  private async enter(path: string, body: object): Promise<void> {
    const epoch = this.epoch;
    const { session, ...status } = await this.call<VaultStatus & { session: string | null }>("POST", path, body, false);
    if (epoch !== this.epoch) throw new VaultLocked(); // locked while the passphrase was being checked
    this.epoch++;
    this.token = session;
    this.set({ status, open: session !== null, deadline: this.deps.now() + (status.seconds_left ?? 0) * 1000, entries: null, problem: "", deleted: null, selected: null, detail: null, shown: null });
    if (session) await this.loadEntries().catch(() => undefined); // the list says so itself and can be asked again
  }

  /** "Lock now": this window goes blank before the server has answered. */
  async lock(): Promise<void> {
    this.lockHere(true);
    const epoch = this.epoch;
    this.takeStatus(await this.call<VaultStatus>("POST", "/lock", {}, false), epoch);
  }

  /** Drop everything decrypted. What was typed stays in memory, and no screen shows it while locked. */
  lockHere(tell: boolean) {
    const was = this.snap.open;
    this.token = null;
    this.epoch++;
    const status = this.snap.status;
    const drafts = Object.fromEntries(
      Object.entries(this.typedDrafts()).map(([id, d]) => [
        id,
        {
          ...d,
          // the notes were only fetched for editing: not typed, so not kept
          ...(!d.isNew && d.values.notes !== null && d.values.notes === d.base.notes ? { base: { ...d.base, notes: null }, values: { ...d.values, notes: null } } : {}),
          theirs: null, ...(d.state === "saving" || d.state === "conflict" ? { state: "failed" as const, error: "The vault was locked before this was confirmed. Save again: nothing is saved twice." } : {}),
        },
      ]),
    );
    this.set({
      open: false, deadline: 0, entries: null, problem: "", deleted: null, wanted: null, selected: null, detail: null, shown: null, drafts,
      status: status && was ? { ...status, state: "locked", this_window: false, seconds_left: null, revision: null } : status,
      clip: this.snap.clip ? { ...this.snap.clip, label: "" } : null,
    }); // prettier-ignore
    if (tell && was) this.deps.announce("locked");
  }

  /** Is the time up? Called every second, and when the page comes back to the front. True after a gap: the computer slept. */
  tick(): boolean {
    const now = this.deps.now();
    const slept = this.ticked > 0 && now - this.ticked > 3_000;
    this.ticked = now;
    if (slept) this.hide(); // the server may have locked meanwhile: first off the screen, then ask
    if (this.snap.open && this.deps.now() >= this.snap.deadline) this.lockHere(false);
    const clip = this.snap.clip;
    if (clip?.state === "counting" && now >= clip.until) void this.clearClipboard();
    if (clip?.state === "cleared" && now >= clip.until) this.set({ clip: null });
    return slept;
  }

  /** A key or a click. */
  used() {
    if (!this.stale || !this.snap.open) return;
    this.stale = false;
    void this.loadEntries()
      .then(() => {
        const now = this.snap.entries?.find((e) => e.id === this.snap.selected);
        if (now && now.revision !== this.snap.detail?.revision) return this.readSelected();
      })
      .catch(() => undefined);
  }

  /** The window goes away: nothing may be left for the browser's "back". */
  close() {
    this.lockHere(false);
    this.set({ drafts: {} });
  }

  // ---- entries
  async loadEntries(): Promise<void> {
    const epoch = this.epoch;
    this.set({ problem: "" });
    try {
      const { entries } = await this.call<{ entries: EntrySummary[] }>("GET", "/entries");
      if (epoch === this.epoch) this.set({ entries });
    } catch (e) {
      if (epoch === this.epoch) this.set({ problem: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  }
  async loadDeleted(): Promise<void> {
    const epoch = this.epoch;
    const { entries } = await this.call<{ entries: EntrySummary[] }>("GET", "/entries/deleted");
    if (epoch === this.epoch) this.set({ deleted: entries });
  }

  select(id: string | null) {
    if (id === this.snap.selected) return;
    this.reading++;
    this.revealing++;
    this.set({ selected: id, detail: null, shown: null, drafts: this.typedDrafts() });
  }
  /** Forms opened and left without typing anything are not kept. */
  private typedDrafts() {
    return Object.fromEntries(Object.entries(this.snap.drafts).filter(([, d]) => d.state !== "editing" || isDirty(d)));
  }
  /** The rest of the selected entry (custom fields, dates of old values). */
  async readSelected(): Promise<void> {
    const id = this.snap.selected;
    if (!id || this.snap.drafts[id]?.isNew) return;
    const [epoch, mine] = [this.epoch, ++this.reading];
    try {
      const detail = await this.call<EntryDetail>("POST", "/entries/read", { id });
      if (epoch === this.epoch && mine === this.reading && this.snap.selected === id) this.take(detail);
    } catch (e) {
      if (e instanceof VaultError && e.status === 404 && epoch === this.epoch) {
        await this.loadEntries(); // gone in another window
        if (this.snap.drafts[id]) return; // what was typed stays on the screen, and saving says what happened
      }
      throw e;
    }
  }
  private take(detail: EntryDetail) {
    const { fields: _f, old: _o, ...summary } = detail;
    const rest = (this.snap.entries ?? []).filter((e) => e.id !== detail.id);
    this.set({
      entries: detail.deleted_at ? rest : [...rest, summary],
      detail: this.snap.selected === detail.id ? (detail.deleted_at ? null : detail) : this.snap.detail,
      ...(detail.deleted_at && this.snap.selected === detail.id && !this.snap.drafts[detail.id] ? { selected: null, shown: null } : {}),
    });
  }

  private reveal(id: string, what: string, revision?: number) {
    return this.call<{ value: string }>("POST", "/entries/reveal", { id, what, ...(revision === undefined ? {} : { revision }) }).then((r) => r.value);
  }
  /** Show one value; the one shown before is hidden. */
  async show(id: string, what: string, revision?: number): Promise<void> {
    const [epoch, mine] = [this.epoch, ++this.revealing];
    this.set({ shown: null });
    const value = await this.reveal(id, what, revision);
    if (epoch === this.epoch && mine === this.revealing && this.snap.selected === id) this.set({ shown: { id, what, value, ...(revision === undefined ? {} : { revision }) } });
  }
  /** The same for a value that was typed here (both versions after a 409): still only one at a time. */
  showTyped(id: string, what: "secret" | "notes" | `field:${string}`) {
    this.revealing++;
    const v = this.snap.drafts[id]?.values;
    const value = what === "secret" || what === "notes" ? v?.[what] : v?.fields.find((f) => `field:${f.id}` === what)?.value;
    this.set({ shown: { id, what: `mine:${what}`, value: value ?? "" } });
  }
  hide() {
    this.revealing++;
    if (this.snap.shown) this.set({ shown: null });
  }

  // ---- clipboard
  /** Copy without showing it; cleared again after 30 seconds. */
  async copy(id: string, what: string, label: string, revision?: number): Promise<void> {
    const [epoch, mine] = [this.epoch, ++this.copying];
    const value = await this.reveal(id, what, revision);
    if (epoch !== this.epoch) throw new VaultLocked();
    if (mine !== this.copying) return; // something else was copied since
    await this.deps.writeClipboard(value);
    this.set({ clip: { label: epoch === this.epoch ? label : "", until: this.deps.now() + CLIP_SECONDS * 1000, state: "counting" } });
  }
  /** A value the page has already (the recovery code): the same rule, gone after 30 seconds. */
  async copyShown(value: string, label: string): Promise<void> {
    this.copying++;
    await this.deps.writeClipboard(value);
    this.set({ clip: { label, until: this.deps.now() + CLIP_SECONDS * 1000, state: "counting" } });
  }
  /** A user name or an address: no secret, so it is not cleared, and it replaces what was there. */
  async copyPlain(text: string): Promise<void> {
    this.copying++;
    await this.deps.writeClipboard(text);
    this.set({ clip: null });
  }
  /** Something else was copied in this page: our value is gone, and clearing would remove the other one. */
  clipReplaced() {
    this.copying++;
    if (this.snap.clip) this.set({ clip: null });
  }
  /** "Do not clear": the person has copied something else, in a program this page knows nothing about. */
  keepClipboard() {
    this.clipReplaced();
  }
  /** Another program is in front now. */
  wentAway() {
    if (this.snap.clip && !this.snap.clip.away) this.set({ clip: { ...this.snap.clip, away: true } });
  }
  async clearClipboard(asked = false): Promise<void> {
    const clip = this.snap.clip;
    if (!clip || clip.state === "cleared") return;
    if (this.deps.hasFocus()) {
      try {
        await this.deps.writeClipboard("");
        const now = this.snap.clip;
        if (now?.until === clip.until) this.set({ clip: now.away && !asked ? { label: "", until: this.deps.now() + 10_000, state: "cleared" } : null });
        return;
      } catch {
        /* the browser wants focus or a click first */
      }
    }
    if (this.snap.clip?.until === clip.until) this.set({ clip: { ...this.snap.clip, state: "pending" } });
  }

  // ---- editing
  startNew(kind: EntryKind): string {
    const id = newId();
    this.select(id); // first: it drops forms without anything typed
    this.set({ drafts: { ...this.snap.drafts, [id]: { id, kind, isNew: true, revision: 0, base: blank(), values: blank(), state: "editing", error: "", theirs: null } } });
    return id;
  }
  startEdit() {
    const d = this.snap.detail;
    if (!d || this.snap.drafts[d.id]) return;
    const base: EntryValues = { title: d.title, username: d.username, url: d.url, secret: null, notes: null, fields: d.fields };
    this.hide();
    this.set({ drafts: { ...this.snap.drafts, [d.id]: { id: d.id, kind: d.kind, isNew: false, revision: d.revision, base, values: base, state: "editing", error: "", theirs: null } } });
  }
  /** An old value back into the form; it counts once it is saved. */
  async useOld(id: string, what: string, revision: number): Promise<void> {
    const epoch = this.epoch;
    const value = await this.reveal(id, what, revision);
    if (epoch !== this.epoch || this.snap.detail?.id !== id) return;
    if (!this.snap.drafts[id]) this.startEdit();
    const v = this.snap.drafts[id]!.values;
    const field = /^field:(.+)$/.exec(what)?.[1];
    if (!field) return this.type(id, { [what]: value });
    const name = this.snap.detail.old.find((o) => o.revision === revision)?.replaced.find((r) => r.what === what)?.name ?? "";
    const has = v.fields.some((f) => f.id === field);
    this.type(id, { fields: has ? v.fields.map((f) => (f.id === field ? { ...f, value } : f)) : [...v.fields, { id: field, name, hidden: true, value }] });
  }
  type(id: string, part: Partial<EntryValues>) {
    const d = this.snap.drafts[id];
    if (d && d.state !== "saving") this.put({ ...d, values: { ...d.values, ...part }, ...(d.state === "failed" ? { state: "editing" as const, error: "" } : {}) });
  }
  /** The note text has to be fetched before it can be edited. */
  async loadNotes(id: string): Promise<void> {
    const epoch = this.epoch;
    this.hide();
    const notes = await this.reveal(id, "notes");
    const d = this.snap.drafts[id];
    if (d && epoch === this.epoch) this.put({ ...d, base: { ...d.base, notes }, values: { ...d.values, notes } });
  }
  private put(d: Draft) {
    this.set({ drafts: { ...this.snap.drafts, [d.id]: d } });
  }
  dropDraft(id: string) {
    const { [id]: gone, ...drafts } = this.snap.drafts;
    this.set({ drafts, ...(gone?.isNew && this.snap.selected === id ? { selected: null, detail: null } : {}) });
  }

  /** Save what was typed. A failure keeps it; the other calls go on meanwhile. True when it is saved. */
  async save(id: string): Promise<boolean> {
    const d = this.snap.drafts[id];
    if (!d || d.state === "saving") return false;
    if (!d.isNew && !isDirty(d)) {
      this.dropDraft(id);
      return true;
    }
    const epoch = this.epoch;
    this.put({ ...d, state: "saving", error: "", theirs: null });
    try {
      const body = d.isNew ? { id, kind: d.kind, ...d.values } : { id, base_revision: d.revision, ...changesOf(d) };
      const detail = await this.call<EntryDetail>("POST", d.isNew ? "/entries/create" : "/entries/update", body);
      this.dropSaved(d);
      if (epoch === this.epoch) this.take(detail);
      return true;
    } catch (e) {
      const now = this.snap.drafts[id];
      if (!now || epoch !== this.epoch) throw e; // locked: lockHere has already kept what was typed
      const conflict = e instanceof VaultError && e.status === 409; // also a new entry whose first save got through without an answer
      const theirs = conflict ? await this.call<EntryDetail>("POST", "/entries/read", { id }).catch(() => null) : null;
      if (epoch !== this.epoch) throw new VaultLocked();
      if (e instanceof VaultError && e.status === 404 && !now.isNew) {
        this.asNew(now);
        return false;
      }
      this.put({ ...now, isNew: now.isNew && !theirs, state: theirs ? "conflict" : "failed", error: e instanceof Error ? e.message : String(e), theirs });
      return false;
    }
  }
  /** The entry is not in the vault any more (deleted for good, or an older version was opened): what was typed can become a new one. */
  private asNew(d: Draft) {
    const id = newId();
    const { [d.id]: _gone, ...drafts } = this.snap.drafts;
    const v = d.values;
    const values = { ...v, secret: v.secret ?? "", notes: v.notes ?? "", fields: v.fields.map((f) => ({ ...f, value: f.value ?? "" })) };
    const error = "This entry is not in the vault any more: it was deleted for good, or an older version was opened. Save again to keep what is here as a new entry. Its old hidden values are not in it.";
    this.set({
      drafts: { ...drafts, [id]: { ...d, id, isNew: true, revision: 0, base: blank(), values, state: "failed", error, theirs: null } },
      entries: this.snap.entries?.filter((e) => e.id !== d.id) ?? null,
      ...(this.snap.selected === d.id ? { selected: id, detail: null, shown: null } : {}),
    });
  }
  /** Without touching the selection: a saved new entry stays the selected one. */
  private dropSaved(saved: Draft) {
    const { [saved.id]: now, ...drafts } = this.snap.drafts;
    if (!now || !sameChanges(now, saved)) return; // locked, unlocked and typed on while the save was running
    this.set({ drafts });
  }
  /** After a 409: put my changes on top of what is there now. */
  async saveMine(id: string): Promise<boolean> {
    const d = this.snap.drafts[id];
    if (!d?.theirs) return false;
    let theirs = d.theirs;
    if (theirs.deleted_at) theirs = await this.call<EntryDetail>("POST", "/entries/restore", { id });
    // the changes are still measured against what I started from, so what the other window changed elsewhere stays
    const fields = mergeFields(d.base.fields, d.values.fields, theirs.fields);
    this.put({ ...d, base: { ...d.base, fields: theirs.fields }, values: { ...d.values, fields }, revision: theirs.revision, state: "editing", theirs: null });
    return this.save(id);
  }
  keepTheirs(id: string) {
    const theirs = this.snap.drafts[id]?.theirs;
    this.dropDraft(id);
    if (theirs) this.take(theirs);
  }

  /** To "Recently deleted". */
  async remove(id: string): Promise<EntryDetail> {
    const e = this.snap.entries?.find((x) => x.id === id);
    if (!e) throw new VaultError(404, "NotFoundError", "This entry is not in the vault any more.");
    const epoch = this.epoch;
    const gone = await this.call<EntryDetail>("POST", "/entries/delete", { id, base_revision: e.revision });
    if (epoch === this.epoch) this.take(gone);
    return gone;
  }
  async restore(id: string): Promise<void> {
    const epoch = this.epoch;
    const back = await this.call<EntryDetail>("POST", "/entries/restore", { id });
    if (epoch !== this.epoch) return;
    this.take(back);
    this.set({ deleted: this.snap.deleted?.filter((e) => e.id !== id) ?? null });
  }
  /** For good, with its history. Only what is in "Recently deleted". */
  async deleteForever(e: EntrySummary): Promise<void> {
    const epoch = this.epoch;
    await this.call("POST", "/entries/delete-forever", { id: e.id, base_revision: e.revision });
    if (epoch === this.epoch) this.set({ deleted: this.snap.deleted?.filter((x) => x.id !== e.id) ?? null });
  }

  // ---- the vault itself
  generate(choice: GeneratorChoice): Promise<Generated> {
    return this.call<Generated>("POST", "/generate", choice);
  }
  versions(): Promise<VersionList> {
    return this.call<VersionList>("GET", "/versions");
  }
  async setIdle(minutes: number): Promise<void> {
    const epoch = this.epoch;
    this.takeStatus(await this.call<VaultStatus>("POST", "/idle", { minutes }), epoch);
  }
  /** Does the passphrase on the recovery sheet open the file? Nothing changes. */
  async check(passphrase: string): Promise<void> {
    await this.call("POST", "/check-sheet", { passphrase });
  }
  /** An error means: not changed. Otherwise `changed` says which passphrase is valid now, also when it is locked. */
  async changePassphrase(current: string, next: string, own = false): Promise<void> {
    const epoch = this.epoch;
    this.changing = true; // a status asked in between would say that this window has no session any more
    const { session, changed: _c, ...status } = await this.call<VaultStatus & { session: string | null; changed: boolean }>("POST", "/passphrase", { current, new: next, own_passphrase_ok: own }).finally(() => (this.changing = false));
    this.deps.announce("changed"); // the sessions of the other windows have ended
    if (epoch !== this.epoch || !session) {
      if (epoch === this.epoch) this.lockHere(false);
      this.set({ changed: "locked" });
      return;
    }
    this.token = session;
    this.epoch++; // answers that were asked with the old session are dropped
    this.takeStatus(status, this.epoch);
    this.set({ changed: "open" });
  }

  // ---- the way back in. Code, answers and address stay with the form that has them.
  /** Not a use of the vault, like `status`. */
  async recovery(): Promise<RecoveryInfo> {
    const epoch = this.epoch;
    const info = await this.call<RecoveryInfo>("GET", "/recovery", undefined, false);
    if (epoch !== this.epoch) throw new VaultLocked();
    return info;
  }
  /** The questions, for somebody who is locked out. */
  recoveryOffer(): Promise<RecoveryOffer> {
    return this.call<RecoveryOffer>("GET", "/recovery/questions", undefined, false);
  }
  /** A new code. It counts after `recoveryConfirm`; until then nothing has changed. */
  async recoveryBegin(passphrase: string, email: string, questions: { question: string; answer: string }[]): Promise<string> {
    const epoch = this.epoch;
    const { code } = await this.call<{ code: string }>("POST", "/recovery/begin", { passphrase, email, questions });
    if (epoch !== this.epoch) throw new VaultLocked(); // the server has dropped it too
    return code;
  }
  recoveryConfirm(code: string, next?: string, own = false): Promise<RecoveryDone> {
    return this.recoveryDone("/recovery/confirm", { code, ...(next ? { new_passphrase: next, own_passphrase_ok: own } : {}) });
  }
  recoveryOff(passphrase: string, next?: string, own = false): Promise<RecoveryDone> {
    return this.recoveryDone("/recovery/off", { passphrase, ...(next ? { new_passphrase: next, own_passphrase_ok: own } : {}) });
  }
  private async recoveryDone(path: string, body: object): Promise<RecoveryDone> {
    const epoch = this.epoch;
    this.changing = true; // as for a new passphrase: the session can be replaced
    const { session, ...done } = await this.call<RecoveryDone & { session: string | null }>("POST", path, body).finally(() => (this.changing = false));
    if (done.passphrase_changed) {
      this.deps.announce("changed"); // the sessions of the other windows have ended
      if (epoch !== this.epoch || !session) {
        if (epoch === this.epoch) this.lockHere(false);
        this.set({ changed: "locked" });
        return done;
      }
      this.token = session;
      this.epoch++;
      this.set({ changed: "open" });
    }
    await this.refreshStatus().catch(() => undefined);
    return done;
  }
  /** Code and answers for a new passphrase. An error means: not changed. Returns the new code, or null: the one just used stays valid. */
  async recoveryReset(code: string, answers: string[], next: string, opts: { version?: string; open_anyway?: boolean; own_passphrase_ok?: boolean } = {}): Promise<string | null> {
    const epoch = this.epoch;
    this.changing = true;
    const { session, code: fresh, reset: _r, ...status } = await this.call<VaultStatus & { session: string | null; code: string | null; reset: boolean }>("POST", "/recovery/reset", { code, answers, new_passphrase: next, ...opts }, false).finally(
      () => (this.changing = false),
    );
    this.deps.announce("changed");
    if (epoch !== this.epoch || !session) {
      this.set({ changed: "locked", ...(epoch === this.epoch ? { status } : {}) });
      return null;
    }
    this.epoch++;
    this.token = session;
    this.set({ status, open: true, changed: "open", deadline: this.deps.now() + (status.seconds_left ?? 0) * 1000, entries: null, problem: "", deleted: null, selected: null, detail: null, shown: null });
    await this.loadEntries().catch(() => undefined); // the list says so itself
    return fresh;
  }
  /** Somebody is typing in a long form: that is use, so the vault does not lock under their hands. Asked at most once a minute. */
  typing() {
    if (!this.snap.open || this.deps.now() - this.typed < 60_000) return;
    this.typed = this.deps.now();
    void this.call("GET", "/entries/deleted").catch(() => undefined);
  }

  // ---- the copy in a private Git repository
  /** Does the login work, and what is there? Changes nothing. The address stays with the one who typed it. */
  syncTest(address: string): Promise<SyncFound> {
    return this.call<SyncFound>("POST", "/sync/test", { address });
  }
  private async sync(path: string, body?: object): Promise<void> {
    const epoch = this.epoch;
    this.takeStatus(await this.call<VaultStatus>("POST", path, body), epoch);
  }
  /** Only after the warnings were read and ticked. */
  syncConnect(address: string, ownPassphrase = false): Promise<void> {
    return this.sync("/sync/connect", { address, understood: true, own_passphrase_ok: ownPassphrase });
  }
  /** The notice and the entries changed on both were looked at. */
  syncSeen(): Promise<void> {
    return this.sync("/sync/seen");
  }
  syncNow(): Promise<void> {
    return this.sync("/sync/now");
  }
  syncPause(paused: boolean): Promise<void> {
    return this.sync("/sync/pause", { paused });
  }
  /** Deletes nothing, here or there. */
  syncDisconnect(): Promise<void> {
    return this.sync("/sync/disconnect");
  }
  /** The other place has another passphrase: with it both are brought together. When it is the valid one from then on, `changed` says so. */
  async openTheirs(passphrase: string, anyway = false): Promise<void> {
    const [epoch, before] = [this.epoch, this.token];
    this.changing = true; // as for a new passphrase: the session can be replaced
    const { session, ...status } = await this.call<VaultStatus & { session: string | null }>("POST", "/sync/open-theirs", { passphrase, open_anyway: anyway }).finally(() => (this.changing = false));
    const other = session !== before;
    if (other) this.deps.announce("changed"); // the sessions of the other windows have ended
    if (epoch !== this.epoch) {
      if (other) this.set({ changed: "theirs" });
      return;
    }
    if (other) {
      this.token = session;
      this.epoch++;
      this.set({ changed: "theirs" });
    }
    this.takeStatus(status, this.epoch);
    if (this.snap.open) await this.loadEntries().catch(() => undefined); // the list says so itself
  }
  /** A computer without a vault takes over the one in the repository. */
  async startFrom(address: string, passphrase: string, anyway = false): Promise<void> {
    await this.enter("/sync/start-from", { address, passphrase, understood: true, ...(anyway ? { open_anyway: true } : {}) });
  }

  changeSeen() {
    if (this.snap.changed) this.set({ changed: null });
  }
  want(what: "new" | null) {
    this.set({ wanted: what });
  }
}

// ---- this window's vault
const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("ppos-vault");

export const vault = new VaultStore({
  fetch: apiFetch,
  now: () => Date.now(),
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  announce: (word) => channel?.postMessage(word),
  writeClipboard: (text) => navigator.clipboard.writeText(text),
  hasFocus: () => document.hasFocus(),
});

const STATUS_EVERY = 15_000;

/** Clock, other windows and clipboard. Runs as long as the app is open, whatever page is shown. */
export function runVault(): () => void {
  let asked = 0;
  const poll = () => {
    asked = Date.now();
    void vault.refreshStatus().catch(() => undefined);
  };
  const second = () => {
    const slept = vault.tick();
    const s = vault.get();
    if (slept && s.open) return poll();
    if (!s.open || document.hidden) return;
    // more often near the end, because another window may have been used meanwhile, and while a copy is on its way
    const sync = s.status?.sync?.state;
    if (Date.now() - asked >= (sync === "running" ? 1_500 : sync === "pending" || s.deadline - Date.now() < 20_000 ? 4_000 : STATUS_EVERY)) poll();
  };
  const onMessage = (e: MessageEvent) => {
    if (e.data === "locked" || e.data === "changed") vault.lockHere(false);
  };
  const onFront = () => {
    vault.tick();
    if (vault.get().open && !document.hidden) poll();
  };
  const onUse = (e: Event) => {
    if (e.type !== "focus") vault.used();
    if (vault.get().clip?.state === "pending") void vault.clearClipboard();
  };
  const onAway = () => vault.wentAway();
  const onOtherCopy = () => vault.clipReplaced();
  const onHide = () => {
    const clip = vault.get().clip;
    if (clip && clip.state !== "cleared") void navigator.clipboard?.writeText("").catch(() => undefined); // may come too late: nothing more can be done
    vault.close();
  };
  const onLeave = (e: BeforeUnloadEvent) => {
    if (Object.values(vault.get().drafts).some((d) => d.state === "saving" || isDirty(d))) e.preventDefault(); // the browser asks: it is in memory only
  };
  const timer = window.setInterval(second, 1000);
  channel?.addEventListener("message", onMessage);
  document.addEventListener("visibilitychange", onFront);
  document.addEventListener("copy", onOtherCopy);
  document.addEventListener("cut", onOtherCopy);
  window.addEventListener("focus", onFront);
  window.addEventListener("blur", onAway);
  const uses = ["focus", "pointerdown", "keydown"] as const;
  uses.forEach((u) => window.addEventListener(u, onUse, true));
  window.addEventListener("pagehide", onHide);
  window.addEventListener("beforeunload", onLeave);
  return () => {
    window.clearInterval(timer);
    channel?.removeEventListener("message", onMessage);
    document.removeEventListener("visibilitychange", onFront);
    document.removeEventListener("copy", onOtherCopy);
    document.removeEventListener("cut", onOtherCopy);
    window.removeEventListener("focus", onFront);
    window.removeEventListener("blur", onAway);
    uses.forEach((u) => window.removeEventListener(u, onUse, true));
    window.removeEventListener("pagehide", onHide);
    window.removeEventListener("beforeunload", onLeave);
  };
}

export const useVault = () => useSyncExternalStore(vault.subscribe, vault.get);
