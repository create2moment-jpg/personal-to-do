/**
 * A saved prompt run on a note: what the model writes is held here, by note, so that leaving the page does not lose it
 * (in memory only, never stored). Locking drops it.
 */
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api } from "./api";
import { errorText } from "./errors";
import { onLockSignal } from "./lockSignal";

export interface PromptSource {
  /** What went along, as it stands in the note: the selection, or the whole note. */
  md: string;
  /** The selection as plain text, to find it again. */
  said: string;
  range: { from: number; to: number } | null;
  inline: boolean;
  code: boolean;
}

export interface PromptRun {
  promptId: string;
  title: string;
  values: Record<string, string>;
  /** The text sent, without underlining and colours. */
  text: string;
  source: PromptSource;
  status: "running" | "done" | "stopped" | "error";
  answer: string;
  part: { sent: number; total: number; cut: boolean } | null;
  /** Other notes the run's text linked to: locking one of them takes the proposal away. */
  used: string[];
  /** Said with the answer: lines left out, or why it failed. */
  note: string;
}

const runs = new Map<string, PromptRun>();
const stops = new Map<string, AbortController>();
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((f) => f());

/** A stand-in for something locked, while the answer is still being written. */
const STAND_IN = /⟦[^⟧]*⟧?/g;

function change(noteId: string, stop: AbortController, more: Partial<PromptRun>) {
  const run = runs.get(noteId);
  if (!run || stops.get(noteId) !== stop || stop.signal.aborted) return; // discarded, or another run took its place
  runs.set(noteId, { ...run, ...more });
  tell();
}

export function startRun(noteId: string, what: Pick<PromptRun, "promptId" | "title" | "values" | "text" | "source">): void {
  stops.get(noteId)?.abort();
  const stop = new AbortController();
  stops.set(noteId, stop);
  runs.set(noteId, { ...what, status: "running", answer: "", part: null, used: [], note: "" });
  tell();
  let answer = "";
  void api
    .notePromptStream(
      { note_id: noteId, prompt_id: what.promptId, values: what.values, text: what.text },
      (e) => {
        if (e.type === "start") change(noteId, stop, { part: { sent: e.sent, total: e.total, cut: e.cut }, used: e.used });
        else if (e.type === "delta") change(noteId, stop, { answer: (answer += e.text).replace(STAND_IN, "(locked)") });
        else if (e.type === "done") change(noteId, stop, { status: "done", answer: e.text, note: e.note });
        else change(noteId, stop, { status: "error", note: e.message, ...(e.drop ? { answer: (answer = "") } : {}) });
      },
      stop.signal,
    )
    .then(() => {
      if (runs.get(noteId)?.status === "running") change(noteId, stop, { status: "error", note: "The answer ended early. Run it again." });
    })
    .catch((e: unknown) => {
      if (!stop.signal.aborted) change(noteId, stop, { status: "error", note: errorText(e) });
    });
}

/** Stop the model; what it wrote so far stays to be read and copied. */
export function stopRun(noteId: string): void {
  const stop = stops.get(noteId);
  if (!stop || runs.get(noteId)?.status !== "running") return;
  change(noteId, stop, { status: "stopped" });
  stop.abort();
}

export function dropRun(noteId: string): void {
  stops.get(noteId)?.abort();
  stops.delete(noteId);
  if (runs.delete(noteId)) tell();
}

/** The place of the selection moved with what was typed. */
export function moveRun(noteId: string, range: { from: number; to: number }): void {
  const run = runs.get(noteId);
  if (run?.source.range) runs.set(noteId, { ...run, source: { ...run.source, range } });
}

export const runOf = (noteId: string): PromptRun | undefined => runs.get(noteId);

export function usePromptRun(noteId: string): PromptRun | undefined {
  return useSyncExternalStore(
    (f) => (listeners.add(f), () => void listeners.delete(f)),
    () => runs.get(noteId),
  );
}

/** The proposals on, or made with, one of these notes. */
function dropLocked(ids: readonly string[]): void {
  for (const [noteId, run] of runs) if (ids.includes(noteId) || run.used.some((id) => ids.includes(id))) dropRun(noteId);
}

onLockSignal((s) => {
  if (s.type === "item-locked") {
    if (s.kind === "note") dropLocked([s.id]);
    return;
  }
  // The lock closed: what is still being written goes. A finished proposal stays, unless a note of it is locked: asked
  // here, as one locked a moment ago may not have been heard of yet. No answer: nothing is kept.
  const running = [...runs].filter(([, run]) => run.status === "running");
  running.forEach(([noteId]) => dropRun(noteId));
  if (running.length) toast("The lock closed: the answer being written was discarded");
  if (runs.size) void api.lockStatus().then((now) => dropLocked(now.locked_notes ?? []), () => [...runs.keys()].forEach(dropRun));
});

/* Prompts last run here, newest first. */
const RECENT = "ppos.prompt-recent";
export function recentPrompts(): string[] {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(RECENT) ?? "[]");
    return Array.isArray(all) ? all.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
export function rememberPrompt(id: string): void {
  try {
    localStorage.setItem(RECENT, JSON.stringify([id, ...recentPrompts().filter((x) => x !== id)].slice(0, 5)));
  } catch {
    /* storage full or blocked */
  }
}

/** The "/" menu and the Improve menu ask the open note's editor for the dialog with this event. */
export const PROMPT_EVENT = "ppos-run-prompt";

let offered: (() => void) | null = null;
/** The open note offers itself to the command menu; the function returned takes the offer away again. */
export function offerPrompt(open: () => void): () => void {
  offered = open;
  return () => void (offered === open && (offered = null));
}
export const promptOffer = () => offered;
