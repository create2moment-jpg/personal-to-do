import { apiFetch } from "./bind";
import { type BoardItem, bounds, clampPlace, DEFAULT_SIZE, MAX_TEXT, newId } from "./board";
import { mendArrow } from "./boardArrows";
import { CHUNK, type ChangesResult, kindRank, patchOf } from "./boardSync";

/** The words a person typed on an item; speaker notes of a frame are typed words too. */
export const typedWords = (i: BoardItem) => [i.kind === "drawing" || i.kind === "image" || i.kind === "card" ? "" : i.text, String(i.style?.notes ?? "")].filter((t) => t.trim()).join("\n\n");

/**
 * Put these items on a new board. After a reload only the edited ones are known, so an arrow or comment may hang on an item
 * that is not among them; the server leaves such an item out. Its words then come as stickies beside the rest.
 * `onStickies`: the items this was done for. `lost`: what did not arrive and has no words, or whose words did not arrive either.
 */
export async function fillNewBoard(items: BoardItem[], send: (upserts: Record<string, unknown>[]) => Promise<ChangesResult>): Promise<{ onStickies: BoardItem[]; lost: BoardItem[] }> {
  const byId = new Map(items.map((i) => [i.id, i]));
  let left = [...items].sort((a, b) => kindRank(a) - kindRank(b)).map((i) => clampPlace(mendArrow(i, byId)));
  // again while it helps: what an item hangs on may have been in a later part
  for (let before = Infinity; left.length && left.length < before; ) {
    before = left.length;
    left = await sendAll(left, send);
  }
  if (!left.length) return { onStickies: [], lost: [] };
  const gone = new Set(left.map((i) => i.id));
  const box = bounds(items.filter((i) => !gone.has(i.id)));
  const [w, h] = DEFAULT_SIZE.sticky;
  const top = Math.max(0, ...items.map((i) => (Number.isFinite(i.z) ? i.z : 0))) + 1;
  const of = new Map<string, BoardItem>(); // a sticky's id → the item whose words it has
  const stickies: BoardItem[] = [];
  for (const i of left) {
    const text = typedWords(i);
    for (let at = 0; at < text.length; at += MAX_TEXT) {
      const n = stickies.length;
      const s: BoardItem = clampPlace({ id: newId(), kind: "sticky", x: (box ? box.x + box.w + 40 : 0) + (n % 4) * (w + 20), y: (box?.y ?? 0) + Math.floor(n / 4) * (h + 20), w, h, z: top + n, text: text.slice(at, at + MAX_TEXT), color: "yellow", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null });
      of.set(s.id, i);
      stickies.push(s);
    }
  }
  const failed = new Set((await sendAll(stickies, send)).map((s) => of.get(s.id)!));
  const words = new Set(of.values());
  return { onStickies: left.filter((i) => words.has(i) && !failed.has(i)), lost: left.filter((i) => !words.has(i) || failed.has(i)) };
}

/** Returns what the server did not take. */
async function sendAll(items: BoardItem[], send: (upserts: Record<string, unknown>[]) => Promise<ChangesResult>): Promise<BoardItem[]> {
  const left: BoardItem[] = [];
  for (let n = 0; n < items.length; n += CHUNK) {
    const part = items.slice(n, n + CHUNK);
    const { revisions } = await send(part.map((i) => patchOf(i, undefined)));
    left.push(...part.filter((i) => !(i.id in revisions)));
  }
  return left;
}

/** How many of these pictures have no file any more (it goes when the last board with it is deleted for good). */
export async function missingPictures(items: BoardItem[]): Promise<number> {
  let n = 0;
  for (const name of new Set(items.filter((i) => i.kind === "image").map((i) => i.text))) {
    const res = await apiFetch(`/api/boards/files/${name}`).catch(() => null);
    void res?.body?.cancel().catch(() => undefined); // only whether it is there
    if (res?.status === 404) n++;
  }
  return n;
}
