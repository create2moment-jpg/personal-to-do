/** Any plain text field as a place for spoken words (B-178), and the one rule for where words may never go. */
import { toast } from "sonner";
import { replaceRange } from "../scratchEdit";
import { spaced } from "../speaking";

type Field = HTMLInputElement | HTMLTextAreaElement;
const isInput = (el: Element): el is HTMLInputElement => el.tagName === "INPUT";
const NOT_TEXT = /^(button|checkbox|color|file|image|radio|range|reset|submit)$/;
const isBox = (el: Element): el is Field => (isInput(el) && !NOT_TEXT.test(el.type)) || el.tagName === "TEXTAREA";
const editable = (el: Element) => !!el.closest("[contenteditable]:not([contenteditable='false'])");
/** Text is written here (whether words may go there is `mayTakeWords`). */
export const takesText = (el: Element | null): el is HTMLElement => !!el && (isBox(el) || editable(el));

/** Speaking is offered on this part of the app at all: not on the Vault page, not in a share view, not where marked. */
export function mayStartHere(el: Element | null): boolean {
  if (window.location.hash.startsWith("#/vault") || document.querySelector(".share-shell")) return false;
  return !el?.closest("[data-no-voice]");
}

/** May spoken words be put into this element? The "never" list of docs/specs/voice-everywhere.md. */
export function mayTakeWords(el: Element | null): boolean {
  if (!takesText(el) || !mayStartHere(el)) return false;
  if (el.getAttribute("aria-readonly") === "true" || el.getAttribute("aria-disabled") === "true") return false;
  if (/one-time-code|password|cc-/.test(el.getAttribute("autocomplete") ?? "")) return false;
  if (/^(numeric|decimal|tel|none)$/.test(el.getAttribute("inputmode") ?? "")) return false;
  if (!isBox(el)) return true;
  if (el.readOnly || el.matches(":disabled")) return false;
  return !isInput(el) || el.type === "text" || el.type === "search";
}

/** The cursor is in another text than `own`: what was said for `own` is not put in by itself. */
export function elsewhere(own: Element): boolean {
  const now = document.activeElement;
  return takesText(now) && !own.contains(now) && !now.closest("[data-voice-control]");
}

/** The selection inside a contenteditable as two text offsets, or null when it is not inside. */
function offsets(el: HTMLElement): [number, number] | null {
  const sel = window.getSelection();
  if (!sel?.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer)) return null;
  const before = document.createRange();
  before.selectNodeContents(el);
  before.setEnd(range.startContainer, range.startOffset);
  const from = before.toString().length;
  return [from, from + range.toString().length];
}

/** Where the cursor is in this field, to see later whether it moved. null: the field is gone. */
export function fieldCaret(el: HTMLElement): string | null {
  if (!el.isConnected) return null;
  // left for anything but the sign (a field of a dialog being closed is still on the page for a moment)
  const now = document.activeElement;
  if (!now || (!el.contains(now) && !now.closest("[data-voice-control]"))) return "elsewhere";
  if (isBox(el)) return `${el.selectionStart}:${el.selectionEnd}`;
  return offsets(el)?.join(":") ?? "out";
}

/** The words at the cursor, as typing them would: one step that one Undo takes back. False: keep them. */
export function insertWords(el: HTMLElement, heard: string): boolean {
  if (!el.isConnected || !mayTakeWords(el)) return false;
  if (isBox(el)) {
    const text = isInput(el) ? heard.replace(/\s*\n\s*/g, " ") : heard;
    const from = el.selectionStart ?? el.value.length;
    const to = el.selectionEnd ?? from;
    const words = spaced(el.value.slice(0, from), text);
    if (el.maxLength >= 0 && el.value.length - (to - from) + words.length > el.maxLength) {
      toast.error(`That is longer than this field takes (${el.maxLength} characters): shorten the words first.`, { id: "voice-long" });
      return false;
    }
    replaceRange(el, from, to, words);
    el.setSelectionRange(from + words.length, from + words.length);
    return true;
  }
  el.focus({ preventScroll: true });
  if (!offsets(el)) {
    const sel = window.getSelection()!;
    sel.selectAllChildren(el);
    sel.collapseToEnd();
  }
  const [from] = offsets(el) ?? [0];
  return document.execCommand("insertText", false, spaced((el.textContent ?? "").slice(0, from), heard));
}

/** The last thing that had the focus before a microphone was tabbed to. */
let lastFocus: Element | null = null;
if (typeof document !== "undefined")
  document.addEventListener("focusin", (e) => {
    if (e.target instanceof Element && !e.target.closest("[data-voice-control]")) lastFocus = e.target;
  });

/** Where the person is: the focus, or what had it before a microphone was pressed. */
export function focusedNow(): Element {
  const el = document.activeElement;
  if (el?.closest("[data-voice-control]")) return lastFocus?.isConnected ? lastFocus : document.body;
  return el ?? document.body;
}

/** The note or board a field belongs to. A field outside them (a dialog, menu or toolbar drawn over the page) belongs to
 *  what is open beneath it, a locked one first: better one password too many than words of a locked board in the open. */
export function itemOf(el: Element) {
  const own = el.closest<HTMLElement>("[data-lock-id]");
  const open = own ? [own] : [...document.querySelectorAll<HTMLElement>("[data-lock-id]")];
  const item = open.find((o) => o.matches("[data-secret]")) ?? open[0];
  const { lockKind, lockId } = item?.dataset ?? {};
  return {
    /** All of them, the one the words are for first. */
    items: (item ? [item, ...open.filter((o) => o !== item)] : []).map((o) => ({ kind: o.dataset.lockKind === "board" ? ("board" as const) : ("note" as const), id: o.dataset.lockId! })),
    noteId: lockKind === "note" ? lockId : undefined,
    boardId: lockKind === "board" ? lockId : undefined,
    others: open.filter((o) => o !== item).map((o) => o.dataset.lockId!),
    locked: !!el.closest("[data-secret]") || !!item?.matches("[data-secret]"),
  };
}
