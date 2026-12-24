/** Set when the data was replaced by a restore (in this or another tab): saving what this tab
 *  still shows would write stale state over the restored data, so writes are refused until it
 *  reloads. */
let restored = false;

const heard = new Set<() => void>();
export const markRestored = () => {
  if (restored) return;
  restored = true;
  for (const f of heard) f();
};
export const onRestored = (fn: () => void): (() => void) => {
  heard.add(fn);
  return () => void heard.delete(fn);
};
export const isRestored = () => restored;
export const RESTORED_MESSAGE = "Data was restored — reload this page before saving anything";
