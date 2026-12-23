/** How a picture of a note is drawn: the picture, its caption and the corner handle for its width (B-151). */
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { NodeSelection } from "@tiptap/pm/state";
import type { NodeView } from "@tiptap/pm/view";
import { setImgSrc } from "../../lib/bind";
import { captionShown, MAX_WIDTH } from "../../lib/pictureText";

export const OPEN_PICTURE_EVENT = "ppos:picture-open";
export interface OpenPicture {
  src: string;
  alt: string;
}
export const MIN_WIDTH = 60;

/** Change something about the picture at `pos`; it stays selected. One undo step. */
export function setPicture(editor: Editor, pos: number, attrs: Record<string, unknown>) {
  const node = editor.state.doc.nodeAt(pos);
  if (!node || node.type.name !== "image") return;
  const tr = editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs });
  editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)));
}

export function pictureView(first: PMNode, editor: Editor, getPos: () => number | undefined): NodeView {
  let node = first;
  const box = document.createElement("span");
  box.className = "note-pic";
  const img = document.createElement("img");
  const caption = document.createElement("span");
  caption.className = "note-pic-caption";
  caption.setAttribute("aria-hidden", "true"); // the picture's alt text says it
  const handle = document.createElement("span");
  handle.className = "note-pic-handle";
  handle.contentEditable = "false";
  handle.title = "Drag to change the width; double-click for the full size";
  box.append(img, handle, caption);

  const show = () => {
    const { src, alt, title, width } = node.attrs as { src?: string; alt?: string | null; title?: string | null; width?: number | null };
    if (alt) img.setAttribute("alt", alt);
    else img.removeAttribute("alt");
    if (title && title !== alt) img.setAttribute("title", title);
    else img.removeAttribute("title");
    img.style.width = width ? `${width}px` : "";
    caption.textContent = alt ?? "";
    caption.hidden = !captionShown(alt, title);
    if (img.dataset.want !== (src ?? "")) setImgSrc(img, src);
  };
  show();

  const open = () => window.dispatchEvent(new CustomEvent<OpenPicture>(OPEN_PICTURE_EVENT, { detail: { src: String(node.attrs.src ?? ""), alt: String(node.attrs.alt ?? "") } }));
  img.addEventListener("dblclick", open);
  box.addEventListener("ppos:open-picture", open);

  const set = (width: number | null) => {
    const pos = getPos();
    if (pos !== undefined && editor.isEditable) setPicture(editor, pos, { width });
  };
  handle.addEventListener("dblclick", () => set(null));
  handle.addEventListener("pointerdown", (e) => {
    if (!editor.isEditable) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const from = img.getBoundingClientRect().width;
    const x = e.clientX;
    const room = editor.view.dom.clientWidth;
    let width = from;
    const move = (m: PointerEvent) => {
      width = Math.round(Math.max(MIN_WIDTH, Math.min(room, from + m.clientX - x)));
      img.style.width = `${width}px`;
    };
    const end = (u: PointerEvent) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      if (u.type === "pointerup" && width !== from) set(Math.min(MAX_WIDTH, width));
      else show();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  });

  return {
    dom: box,
    update: (n) => {
      if (n.type !== node.type) return false;
      node = n;
      show();
      return true;
    },
    selectNode: () => box.classList.add("ProseMirror-selectednode"),
    deselectNode: () => box.classList.remove("ProseMirror-selectednode"),
    stopEvent: (e) => e.target === handle,
    ignoreMutation: () => true,
  };
}
