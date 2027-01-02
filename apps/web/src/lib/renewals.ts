import type { RenewalOut } from "./api.gen";
import { LOOK } from "./reminders";

/** Renewals (B-204): wording and when to say something. Pure, so it is unit-tested. */
export type RenewalKind = RenewalOut["kind"];

export const KIND_LABEL: Record<RenewalKind, string> = {
  subscription: "Subscription",
  password: "Password",
  licence: "Licence",
  document: "Document",
  other: "Other",
};

export const EVERY: [months: number, label: string][] = [
  [0, "Once"],
  [1, "Every month"],
  [2, "Every 2 months"],
  [3, "Every 3 months"],
  [6, "Every 6 months"],
  [12, "Every year"],
  [24, "Every 2 years"],
  [36, "Every 3 years"],
];

export const everyLabel = (months: number): string => EVERY.find(([m]) => m === months)?.[1] ?? `Every ${months} months`;

/** "in 5 days", "today", "3 days ago". */
export function leftLabel(days: number): string {
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return days > 0 ? `in ${days} days` : `${-days} days ago`;
}

/** What needs a look now: ran out, or inside its own reminder time. */
export const dueNow = (all: RenewalOut[]): RenewalOut[] => all.filter((r) => r.state !== "later");

/** The step a renewal has reached: its own first reminder, a week before, the day before, the day itself, after it. */
function step(r: RenewalOut): string | null {
  if (r.state === "later") return null;
  if (r.days_left < 0) return "over";
  for (const s of [0, 1, 7]) if (r.days_left <= s) return String(s);
  return "first";
}

const SAID_MAX = 400;
const keyOf = (r: RenewalOut): string | null => {
  const s = step(r);
  return s === null ? null : `${r.id}:${r.due_on}:${s}`;
};

/** The steps that count now. */
export const renewalKeys = (all: RenewalOut[]): string[] => all.flatMap((r) => keyOf(r) ?? []);

/** One message for everything that reached a new step; each step is said once, also when the app was closed on that day. */
export function renewalNews(all: RenewalOut[], said: readonly string[]): { title: string; body: string; hint: string; said: string[]; fresh: string[] } | null {
  const now = all.flatMap((r) => {
    const key = keyOf(r);
    return key ? [{ r, key }] : [];
  });
  const fresh = now.filter((x) => !said.includes(x.key));
  if (!fresh.length) return null;
  const line = (r: RenewalOut) => `${r.name} ${r.days_left < 0 ? "ran out" : "runs out"} ${leftLabel(r.days_left)}`;
  const [first] = fresh;
  return {
    hint: LOOK,
    fresh: fresh.map((x) => x.key),
    title: fresh.length === 1 ? line(first!.r) : `${fresh.length} renewals need a look`,
    body: fresh.length === 1 ? [KIND_LABEL[first!.r.kind], first!.r.cost].filter(Boolean).join(" · ") : fresh.slice(0, 3).map((x) => line(x.r)).join(", ") + (fresh.length > 3 ? "…" : ""),
    said: [...said.filter((k) => !now.some((x) => x.key === k)), ...now.map((x) => x.key)].slice(-SAID_MAX), // older steps stay: an Undo may bring one back
  };
}
