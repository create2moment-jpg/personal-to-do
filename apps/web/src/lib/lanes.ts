/** Spans that overlap in time share the height: which lane each one is in, and how many its group needs. */
export function lanes(spans: { from: number; to: number }[]): { lane: number; of: number }[] {
  const out = spans.map(() => ({ lane: 0, of: 1 }));
  const order = spans.map((_, i) => i).sort((a, b) => spans[a]!.from - spans[b]!.from || spans[b]!.to - spans[a]!.to || a - b);
  let group: number[] = [];
  let ends: number[] = []; // of the last span in each lane of the group
  const close = () => {
    for (const i of group) out[i]!.of = ends.length;
    group = [];
    ends = [];
  };
  for (const i of order) {
    const s = spans[i]!;
    if (ends.every((e) => e <= s.from)) close();
    const free = ends.findIndex((e) => e <= s.from);
    const lane = free < 0 ? ends.length : free;
    ends[lane] = Math.max(s.to, s.from + 1);
    out[i]!.lane = lane;
    group.push(i);
  }
  close();
  return out;
}
