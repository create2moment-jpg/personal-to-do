/** "Lock now" hides the whole page from the click until the app has locked; when it cannot, that is said on top of it. */
export type Cover = null | { failed: string | null };
let cover: Cover = null;
const heard = new Set<() => void>();
export function setCover(next: Cover): void {
  cover = next;
  for (const f of heard) f();
}
export const getCover = () => cover;
/** Done when the page is not covered: reading waits for this, so nothing locked comes into the page beneath the cover. */
export const coverLifted = (): Promise<void> =>
  new Promise((done) => {
    if (!cover) return done();
    const off = subscribeCover(() => void (!cover && (off(), done())));
  });
export function subscribeCover(f: () => void): () => void {
  heard.add(f);
  return () => void heard.delete(f);
}
