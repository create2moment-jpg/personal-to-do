/** The drawing that is open over the page (B-157). */
export interface Drawing {
  board: string;
  /** Its name when it was opened. */
  title: string;
  /** It was closed; `title` is its name now (the link in the note follows a rename). */
  onClose?: (title: string) => void;
}

let open: Drawing | null = null;
const listeners = new Set<() => void>();
export function openDrawing(d: Drawing | null): void {
  open = d;
  listeners.forEach((f) => f());
}
export const drawing = () => open;
export const subscribeDrawing = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
