/** The assistant's answers kept for this tab. They may quote notes and boards, so a lock drops them. */
import { onLockSignal } from "./lockSignal";
import type { AssistantAnswer } from "./types";

const KEY = "assistant-answers";
let saved: AssistantAnswer[] | null = null;
const listeners = new Set<() => void>();

export function loadAnswers(): AssistantAnswer[] {
  if (saved) return saved;
  try {
    saved = JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as AssistantAnswer[];
  } catch {
    saved = [];
  }
  return saved;
}
export function keepAnswers(next: AssistantAnswer[]): void {
  saved = next;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* private window or full storage: answers just aren't kept across a reload */
  }
}
export function forgetAnswers(): void {
  saved = [];
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* nothing to remove */
  }
  listeners.forEach((f) => f());
}
export function onAnswersForgotten(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
onLockSignal(() => forgetAnswers());
