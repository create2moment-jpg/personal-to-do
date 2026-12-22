/** Which rows of a long list of equal rows are on screen (with some spare above and below). Pure. */
export function visibleRange(scrollTop: number, height: number, row: number, total: number, spare = 8): { from: number; to: number } {
  if (row <= 0 || total <= 0) return { from: 0, to: 0 };
  const from = Math.max(0, Math.min(total - 1, Math.floor(scrollTop / row) - spare));
  const to = Math.min(total, Math.ceil((scrollTop + height) / row) + spare);
  return { from, to: Math.max(to, from + 1) };
}

/** The pages that hold these rows. */
export function pagesFor(range: { from: number; to: number }, page: number): number[] {
  if (range.to <= range.from) return [0];
  const out: number[] = [];
  for (let p = Math.floor(range.from / page); p <= Math.floor((range.to - 1) / page); p++) out.push(p);
  return out;
}

/** The scroll position that brings a row into view, or null when it is already fully visible. */
export function scrollToRow(index: number, scrollTop: number, height: number, row: number): number | null {
  const top = index * row;
  if (top < scrollTop) return top;
  if (top + row > scrollTop + height) return top + row - height;
  return null;
}

/** The row a key press goes to, or null when the key does not move in the list. */
export function rowForKey(key: string, index: number, total: number, perScreen: number): number | null {
  const to = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: total - 1, PageDown: index + perScreen, PageUp: index - perScreen }[key];
  return to === undefined || !total ? null : Math.max(0, Math.min(total - 1, to));
}
