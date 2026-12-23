/**
 * Lines of a quick-add row that are on their way: the row is empty again at once, so when the page is closed before the
 * answer came, the line is only here. The next start puts it back into its row, with the key it was sent with: when it
 * had arrived after all, Enter makes no second one.
 */
import { holdTab, tabAlive } from "./boardSync";
import { randomId } from "./noteSaver";
import { putDraft } from "./saveInTurn";

const PREFIX = "ppos:adding:";
const PAGE = `a${randomId()}`;

interface Line {
  lane: string;
  text: string;
  key: string;
}

/** Returns: it was saved, or waits in its row. */
export function underWay(line: Line): () => void {
  holdTab(PAGE);
  const key = `${PREFIX}${PAGE}:${randomId()}`;
  try {
    window.localStorage.setItem(key, JSON.stringify(line));
  } catch {
    /* storage blocked: closing the page asks first (saveInTurn) */
  }
  return () => {
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* see above */
    }
  };
}

/** What a page that is gone could not finish goes back into its row. */
export async function resumeAdds(alive: (page: string) => Promise<boolean> = tabAlive): Promise<void> {
  let keys: string[] = [];
  try {
    keys = Object.keys(window.localStorage).filter((k) => k.startsWith(PREFIX));
  } catch {
    return;
  }
  for (const key of keys) {
    const page = key.slice(PREFIX.length).split(":")[0]!;
    if (page === PAGE || (await alive(page))) continue;
    try {
      const line = JSON.parse(window.localStorage.getItem(key) ?? "null") as Line | null; // null: another window was first
      window.localStorage.removeItem(key);
      if (line?.text) putDraft(line.lane, line.text, line.key);
    } catch {
      /* unreadable: nothing to put back */
    }
  }
}
