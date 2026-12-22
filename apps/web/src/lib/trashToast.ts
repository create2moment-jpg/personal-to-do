import type { EmptyResult } from "./api";

/** "Deleted 3 notes for good", plus a note when something deleted since the list was made was kept. */
export function emptiedMessage(r: EmptyResult, one: string, many: string): string {
  const base = `Deleted ${r.removed} ${r.removed === 1 ? one : many} for good`;
  return r.skipped > 0 ? `${base}. ${r.skipped} deleted a moment ago ${r.skipped === 1 ? "was" : "were"} kept in the trash.` : base;
}
