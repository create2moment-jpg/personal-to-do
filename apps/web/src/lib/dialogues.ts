/** Reviews and development dialogues (B-180): what the screens share. */
import { useSyncExternalStore } from "react";
import type { DialogueRowOut } from "./api.gen";
import { addDays, isoDay } from "./util";

export type DialogueKind = DialogueRowOut["kind"];
export const KIND_NAME: Record<DialogueKind, string> = { development: "Development dialogue", review: "Performance review", other: "Conversation" };

/** The address of an occasion, under Reviews: `#/reviews/d-<id>`. */
export const dialogueArg = (id: string) => `d-${id}`;

/** Those that are at most two weeks ahead, the next one first. */
export function comingSoon<T extends { day: string }>(all: T[], today: string = isoDay()): T[] {
  const until = addDays(today, 14);
  return all.filter((d) => d.day >= today && d.day <= until).sort((a, b) => a.day.localeCompare(b.day));
}

/** What a new occasion starts with: from the meeting sheet its title, day and person. */
export interface NewDialogue {
  title?: string;
  day?: string;
  person_id?: string | null;
}

let asked: NewDialogue | null = null;
const listeners = new Set<() => void>();
const set = (v: NewDialogue | null) => {
  asked = v;
  listeners.forEach((l) => l());
};
export const openNewDialogue = (preset: NewDialogue = {}) => set(preset);
export const closeNewDialogue = () => set(null);
export const useNewDialogue = (): NewDialogue | null =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => asked,
    () => asked,
  );
