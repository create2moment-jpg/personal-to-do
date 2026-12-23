/** Ask and prepare (B-140): the calls, and what the page keeps of the last answer. Memory only: nothing is stored in
 *  the browser, and a lock forgets it. */
import { request, streamEvents } from "./api";
import { onAnswersForgotten } from "./assistantAnswers";
import type { AssistantAnswer } from "./types";

export interface Looked {
  label: string;
  found: number;
}
export type AskAnswer = AssistantAnswer & { lookups: Looked[] };

export interface Step {
  was?: string | null;
  kind: "day" | "task" | "note";
  title: string;
  day?: string | null;
  priority?: number | null;
  task_id?: string;
  body?: string;
  note_id?: string;
  position?: number;
  digest?: string;
  rev?: number;
  /** Shown only. */
  minutes?: number;
  why?: string;
  from_note?: string;
}
export interface LoadDay {
  day: string;
  capacity: number;
  planned: number;
  meetings: number;
}
export interface Prepared {
  key: string;
  steps: Step[];
  days: LoadDay[];
  by: "model" | "app";
  model: string;
  dropped: number;
  message: string;
}
export type AskEvent =
  | ({ type: "look" } & Looked)
  | { type: "thinking"; round: number }
  | ({ type: "answer" } & AskAnswer)
  | ({ type: "steps" } & Prepared)
  | { type: "error"; message: string };

export interface Left {
  title: string;
  why: string;
}
export interface Choices {
  meetings: { id: string; title: string; start_at: string }[];
  notes: { id: string; title: string }[];
}

const SENT: (keyof Step)[] = ["kind", "title", "day", "priority", "task_id", "body", "note_id", "position", "digest", "rev", "was"];

export const ask = {
  status: () => request<{ on: boolean; why: string }>("GET", "/api/ask/status"),
  choices: () => request<Choices>("POST", "/api/ask/choices"),
  question: (question: string, onEvent: (e: AskEvent) => void, signal: AbortSignal) => streamEvents("/api/ask/question", { question }, onEvent, signal),
  prepare: (body: { job: "week" | "meeting" | "notes"; meeting_id?: string; note_ids?: string[] }, onEvent: (e: AskEvent) => void, signal: AbortSignal) => streamEvents("/api/ask/prepare", body, onEvent, signal),
  apply: (steps: Step[], key: string) =>
    request<{ done: string[]; failed: Left[]; undo: string }>("POST", "/api/ask/apply", { key, steps: steps.map((s) => Object.fromEntries(SENT.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]))) }),
  undo: (undo: string) => request<{ undone: number; left: Left[]; partly: Left[] }>("POST", "/api/ask/undo", { undo }),
};

export type Picked = Step & { key: number; on: boolean };
export interface Kept {
  question: string;
  looked: Looked[];
  step: number; // model calls begun in the run
  plan: (Omit<Prepared, "steps"> & { steps: Picked[] }) | null;
  result: { done: string[]; failed: Left[]; undo: string; undone?: number; left?: Left[]; partly?: Left[] } | null;
}
export const NOTHING_KEPT: Kept = { question: "", looked: [], step: 0, plan: null, result: null };

let kept: Kept = NOTHING_KEPT;
let asked = ""; // a question from the command menu, taken by the page when it shows
const listeners = new Set<() => void>();

export const askStore = {
  get: () => kept,
  set(change: Partial<Kept>) {
    kept = { ...kept, ...change };
    listeners.forEach((f) => f());
  },
  subscribe(f: () => void) {
    listeners.add(f);
    return () => void listeners.delete(f);
  },
  later(question: string) {
    asked = question;
    listeners.forEach((f) => f());
  },
  take() {
    const q = asked;
    asked = "";
    return q;
  },
};
onAnswersForgotten(() => askStore.set(NOTHING_KEPT));
