/** Store what every window of the app in this browser still holds (before a picture is removed for good: a link typed
 *  but not saved must count as a use). */
import { saveEverything } from "./saveAll";

type Say = { type: "ask"; ask: string } | { type: "here"; ask: string; from: string } | { type: "done"; ask: string; from: string; left: string | null };

const me = Math.random().toString(36).slice(2);
const open = (): BroadcastChannel | null => {
  try {
    return typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("ppos-save");
  } catch {
    return null;
  }
};

/** Listen for the asking of other windows; for as long as the page lives. */
export function answerSaveAsks(): void {
  const channel = open();
  if (!channel) return;
  channel.onmessage = (e: MessageEvent<Say>) => {
    const { type, ask } = e.data;
    if (type !== "ask") return;
    channel.postMessage({ type: "here", ask, from: me } satisfies Say);
    void saveEverything()
      .catch(() => "text in another window")
      .then((left) => channel.postMessage({ type: "done", ask, from: me, left } satisfies Say));
  };
}

/** Null when everything is stored, else what is not. */
export async function saveAllWindows(waitMs = 10_000): Promise<string | null> {
  const channel = open();
  const ask = `${me}-${Date.now()}`;
  const waiting = new Set<string>();
  let elsewhere: string | null = null;
  if (channel) {
    channel.onmessage = (e: MessageEvent<Say>) => {
      const m = e.data;
      if (m.ask !== ask) return;
      if (m.type === "here") waiting.add(m.from);
      if (m.type === "done") {
        waiting.delete(m.from);
        if (m.left) elsewhere = `${m.left}, in another window`;
      }
    };
    channel.postMessage({ type: "ask", ask } satisfies Say);
  }
  const end = Date.now() + waitMs;
  const [here] = await Promise.all([saveEverything(), new Promise((done) => setTimeout(done, 400))]);
  while (waiting.size && Date.now() < end) await new Promise((done) => setTimeout(done, 100));
  channel?.close();
  return here ?? elsewhere ?? (waiting.size ? "a window that does not answer" : null);
}
