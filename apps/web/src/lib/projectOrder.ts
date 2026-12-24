/**
 * The order of the row of projects on a project's page: the last opened first (kept in this browser). It is taken when
 * the project pages are entered and stays while one goes from project to project, so the row does not jump under the
 * pointer and going through it reaches every one.
 */
const KEY = "ppos.projects.opened";
const KEPT = 50;
let row: string[] | null = null;

function opened(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function noteOpened(id: string): void {
  row ??= opened();
  try {
    localStorage.setItem(KEY, JSON.stringify([id, ...opened().filter((x) => x !== id)].slice(0, KEPT)));
  } catch {
    /* private window or full: the order is by name then */
  }
}

/** These projects (given by name) in the row's order; one never opened comes after, by name. */
export function inRowOrder<T extends { id: string }>(projects: T[]): T[] {
  row ??= opened();
  const at = (p: T) => {
    const i = row!.indexOf(p.id);
    return i < 0 ? row!.length : i;
  };
  return [...projects].sort((a, b) => at(a) - at(b));
}

if (typeof window !== "undefined")
  window.addEventListener("hashchange", () => void (window.location.hash.startsWith("#/project/") || (row = null)));
