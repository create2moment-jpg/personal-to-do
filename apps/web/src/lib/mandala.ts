import type { MandalaOut } from "./api.gen";

/** Where things stand in a box of nine, read like text; 0 is the middle. */
export const AROUND = [1, 2, 3, 4, 0, 5, 6, 7, 8] as const;
export const NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
export const MAX_CELL = 200;

/** The cell of the chart at a spot: box 0 holds the topic and its parts, box 3 part 3 (again) and its details. */
export const placeAt = (box: number, spot: number): string => (box === 0 ? String(spot) : spot === 0 ? String(box) : `${box}.${spot}`);

export const cellName = (box: number, spot: number): string =>
  box === 0 ? (spot === 0 ? "Topic" : `Part ${spot}`) : spot === 0 ? `Part ${box}, in its own box` : `Part ${box}, step ${spot}`;

/** Enter goes on: topic, the parts, then the steps box by box. */
export function nextSpot(box: number, spot: number): [number, number] | null {
  if (spot < 8) return [box, spot + 1];
  return box < 8 ? [box + 1, 1] : null;
}

/** The neighbour on the page, over the edge of a box too. */
export function neighbour(box: number, spot: number, dx: number, dy: number): [number, number] | null {
  const b = AROUND.indexOf(box as 0);
  const s = AROUND.indexOf(spot as 0);
  const x = (b % 3) * 3 + (s % 3) + dx;
  const y = Math.floor(b / 3) * 3 + Math.floor(s / 3) + dy;
  if (x < 0 || y < 0 || x > 8 || y > 8) return null;
  return [AROUND[Math.floor(y / 3) * 3 + Math.floor(x / 3)]!, AROUND[(y % 3) * 3 + (x % 3)]!];
}

/** The lines of a pasted list, without their bullets and numbers. */
export const pastedLines = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "").trim())
    .filter(Boolean);

const textOf = (m: MandalaOut, place: string) => m.cells[place]?.text ?? "";

/** How many steps of a part are written, and how many of those are done. */
export const filled = (m: MandalaOut, part: number): number => NUMBERS.filter((n) => textOf(m, `${part}.${n}`)).length;
export const doneIn = (m: MandalaOut, part: number): number => NUMBERS.filter((n) => textOf(m, `${part}.${n}`) && m.cells[`${part}.${n}`]!.done).length;
export const totals = (m: MandalaOut) => ({
  parts: NUMBERS.filter((n) => textOf(m, String(n))).length,
  steps: NUMBERS.reduce((sum, n) => sum + filled(m, n), 0),
  done: NUMBERS.reduce((sum, n) => sum + doneIn(m, n), 0),
});

export function summary(m: MandalaOut): string {
  const { parts, steps, done } = totals(m);
  return [parts < 8 && `${parts} of 8 parts`, done ? `${done} of ${steps} steps done` : `${steps} ${steps === 1 ? "step" : "steps"}`].filter(Boolean).join(", ");
}

/** What to do now: a written step that is open, of the box that is looked at first; otherwise the next thing to write. */
export function nextUp(m: MandalaOut, box: number): { at: [number, number]; text: string; write: boolean } | null {
  const order = box ? [box, ...NUMBERS.filter((n) => n !== box)] : [...NUMBERS];
  for (const p of order) for (const n of NUMBERS) if (textOf(m, `${p}.${n}`) && !m.cells[`${p}.${n}`]!.done) return { at: [p, n], text: textOf(m, `${p}.${n}`), write: false };
  for (const p of order)
    if (textOf(m, String(p))) {
      const free = NUMBERS.find((n) => !textOf(m, `${p}.${n}`));
      if (free) return { at: [p, free], text: textOf(m, String(p)), write: true };
    }
  return null;
}

/** The chart as an indented list, for a note or a message. */
export function asList(m: MandalaOut): string {
  const out = [`# ${m.topic || "No topic yet"}`, ""];
  for (const p of NUMBERS) {
    const details = NUMBERS.filter((d) => textOf(m, `${p}.${d}`)).map((d) => `  - [${m.cells[`${p}.${d}`]!.done ? "x" : " "}] ${textOf(m, `${p}.${d}`)}`);
    if (!textOf(m, String(p)) && !details.length) continue;
    out.push(`- ${textOf(m, String(p)) || `Part ${p}`}`, ...details);
  }
  return `${out.join("\n")}\n`;
}
