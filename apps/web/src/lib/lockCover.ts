/** "Lock now" hides the whole page from the click until the app has locked; when it cannot, that is said on top of it. */
export type Cover = null | { failed: string | null };
let cover: Cover = null;
const heard = new Set<() => void>();
export function setCover(next: Cover): void {
  cover = next;
  for (const f of heard) f();
}
export const getCover = () => cover;
export function subscribeCover(f: () => void): () => void {
  heard.add(f);
  return () => void heard.delete(f);
}
