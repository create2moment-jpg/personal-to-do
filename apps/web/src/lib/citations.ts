/** AI drafts cite records as [S1], [T2] … — positional codes that change when the numbers are refreshed. */
const CODE = /\[([A-Z]\d{1,3})\]/g;

/** The codes cited in a bullet, in order, without duplicates. */
export function citedCodes(text: string): string[] {
  return [...new Set([...text.matchAll(CODE)].map((m) => m[1]!))];
}

/**
 * Make a bullet safe to keep: drop the codes and say, in words, what it rests on.
 * "Completed 4 tasks [S1]" → "Completed 4 tasks (from: 4 tasks completed, 2h estimated)".
 */
export function readableBullet(text: string, items: Record<string, string>, max = 80): string {
  const basis = citedCodes(text)
    .map((c) => items[c])
    .filter((t): t is string => !!t)
    .map((t) => (t.length > max ? `${t.slice(0, max - 1)}…` : t));
  const plain = text.replace(CODE, "").replace(/\s+([.,;:!?])/g, "$1").replace(/\s{2,}/g, " ").trim();
  const norm = (t: string) => t.toLowerCase().replace(/[\s.]+/g, " ").trim();
  // a bullet that just repeats its source needs no "(from: …)" tail
  if (!basis.length || basis.every((b) => norm(plain).includes(norm(b)) || (plain.length >= 12 && norm(b).includes(norm(plain))))) return plain;
  const end = /[.!?]$/.exec(plain)?.[0] ?? "";
  return `${end ? plain.slice(0, -1) : plain} (from: ${basis.join("; ")})${end}`;
}
