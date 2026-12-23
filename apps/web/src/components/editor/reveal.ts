import type { Editor } from "@tiptap/core";
import { titleKey } from "../wikilink";
import { openAt } from "./folding";

/** Going to a place in a note: whatever is folded over it opens first. */

interface Wish {
  title: string;
  heading: string;
  at: number;
}
let wish: Wish | null = null;
const EVENT = "ppos-reveal-heading";

/** A link `[[Note#Heading]]` was followed: the note scrolls there when it is on the screen (now, or once it has loaded or is unlocked). */
export function askHeading(title: string, heading: string | null) {
  wish = heading ? { title: titleKey(title), heading, at: Date.now() } : null;
  if (wish) window.dispatchEvent(new Event(EVENT));
}
export function takeHeading(title: string): string | null {
  if (!wish || wish.title !== titleKey(title) || Date.now() - wish.at > 60_000) return null;
  const { heading } = wish;
  wish = null;
  return heading;
}
/** "From note" on a task: the note scrolls to the line tied with this link, once it is on the screen. */
let line: { note: string; link: string; at: number } | null = null;
export function askTaskLine(note: string, link: string) {
  line = { note, link, at: Date.now() };
  window.dispatchEvent(new Event(EVENT));
}
export function takeTaskLine(note: string): string | null {
  if (!line || line.note !== note || Date.now() - line.at > 60_000) return null;
  const { link } = line;
  line = null;
  return link;
}
export function onHeadingAsked(run: () => void): () => void {
  window.addEventListener(EVENT, run);
  return () => window.removeEventListener(EVENT, run);
}

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Where a heading (or a `^block` mark) is in the note; null when it has none of that name. */
export function findPlace(editor: Editor, heading: string): number | null {
  let found: number | null = null;
  const block = heading.startsWith("^") ? heading : null;
  editor.state.doc.descendants((n, pos) => {
    if (found !== null) return false;
    if (block ? n.isTextblock && new RegExp(`(^|\\s)\\^${block.slice(1).replace(/[^\w-]/g, "")}\\s*$`).test(n.textContent) : n.type.name === "heading" && plain(n.textContent) === plain(heading)) found = pos;
    return !n.isTextblock;
  });
  return found;
}

export function reveal(editor: Editor, pos: number) {
  const tr = openAt(editor.state, pos);
  if (tr) editor.view.dispatch(tr);
  requestAnimationFrame(() => {
    if (editor.isDestroyed) return;
    const el = editor.view.nodeDOM(pos);
    if (el instanceof HTMLElement) el.scrollIntoView({ behavior: "smooth", block: "center" });
  });
}

/** The outline under a note names its headings by number (headings of embedded notes do not count). */
export function revealHeading(editor: Editor, index: number) {
  const el = [...editor.view.dom.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")].filter((h) => !h.closest(".note-embed-slot"))[index];
  if (!el) return;
  const tr = openAt(editor.state, editor.view.posAtDOM(el, 0));
  if (tr) editor.view.dispatch(tr);
  requestAnimationFrame(() => el.isConnected && el.scrollIntoView({ behavior: "smooth", block: "center" }));
}
