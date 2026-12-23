/**
 * Pictures on their way into a note (B-151). The note's text holds nothing of a picture until the server has it: a
 * placeholder (a decoration, never saved) marks its place and moves with what is typed. A failed one stays there with
 * "Try again". The files are held in memory only.
 */
import { type Editor, Extension } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { splitBlock } from "@tiptap/pm/commands";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { captionFor, clipboardPictures, pickPictures } from "../../lib/noteImages";
import { onUnlocked } from "../../lib/lock";
import { queryClient } from "../../lib/queries";
import { askBeforeLosing } from "../../lib/unsaved";
import "../../styles/note-pictures.css";

interface Upload {
  id: number;
  noteId: string;
  file: File;
  preview: string;
  /** Where it goes, in the editor that last showed the note. */
  pos: number;
  error: string | null;
  url: string | null;
}

const uploads = new Map<number, Upload>();
const views = new Map<string, EditorView>();
let count = 0;
const key = new PluginKey<DecorationSet>("pictureUploads");
/** A picture was put in (`done`), at `from`, and now ends at `to`. */
interface Done {
  done: number;
  from: number;
  to: number;
}

askBeforeLosing(() => uploads.size > 0);
onUnlocked(() => {
  for (const u of uploads.values()) if (u.error) void send(u);
});

const mine = (noteId: string) => [...uploads.values()].filter((u) => u.noteId === noteId);

function forget(u: Upload) {
  uploads.delete(u.id);
  URL.revokeObjectURL(u.preview);
}

function redraw(noteId: string) {
  const view = views.get(noteId);
  if (view) view.dispatch(view.state.tr.setMeta(key, true).setMeta("addToHistory", false));
}

function placeholder(u: Upload): HTMLElement {
  const el = document.createElement("span");
  el.className = `note-upload${u.error ? " failed" : ""}`;
  el.contentEditable = "false";
  el.setAttribute("role", "status");
  const img = document.createElement("img");
  img.src = u.preview;
  img.alt = "";
  const words = document.createElement("span");
  words.textContent = u.error ?? "Uploading…";
  el.append(img, words);
  if (u.error) {
    const button = (label: string, run: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn sm";
      b.textContent = label;
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = run;
      el.append(b);
    };
    button("Try again", () => void send(u));
    button("Remove", () => {
      forget(u);
      redraw(u.noteId);
    });
  }
  return el;
}

async function send(u: Upload) {
  u.error = null;
  redraw(u.noteId);
  try {
    u.url ??= (await api.uploadNoteImage(u.file, u.noteId)).url;
  } catch (e) {
    const status = (e as { status?: number } | null)?.status;
    u.error = status === undefined ? "Not added: Personal OS can’t be reached." : `Not added: ${(e as Error).message}`;
    return redraw(u.noteId);
  }
  place(u);
}

/** The picture is stored: it goes where its placeholder is. */
function place(u: Upload) {
  if (!uploads.has(u.id) || !u.url) return;
  const view = views.get(u.noteId);
  if (!view) return void appendLater(u);
  if (!view.editable) return void setTimeout(() => place(u), 300); // the note is held: its text is on the way elsewhere
  const { schema, doc } = view.state;
  const node = schema.nodes.image!.create({ src: u.url, alt: captionFor(u.file) });
  const from = Math.min(u.pos, doc.content.size);
  const $at = doc.resolve(from);
  const tr = view.state.tr;
  let to: number;
  if ($at.parent.inlineContent && $at.parent.canReplaceWith($at.index(), $at.index(), node.type)) {
    tr.insert(from, node);
    to = from + node.nodeSize;
  } else {
    // a code block or between blocks: a line of its own after it
    const after = $at.parent.inlineContent ? $at.after() : from;
    const line = schema.nodes.paragraph!.create(null, node);
    tr.insert(after, line);
    to = after + line.nodeSize - 1;
  }
  forget(u);
  view.dispatch(tr.setMeta(key, { done: u.id, from, to } satisfies Done));
}

/** The note was left before its picture was stored: it goes to the end of the note, as text added from outside. */
async function appendLater(u: Upload) {
  const { addTextToNote } = await import("./moveTextTo");
  const added = await addTextToNote(`![${captionFor(u.file)}](${u.url})`, { id: u.noteId }, queryClient, (n) => (window.location.hash = `/notes/${n.id}`), "The picture is kept: open the note to see it.");
  if (added) forget(u);
  else u.error = "Not added yet.";
}

/** Put pictures into the note of this editor at the cursor, or at `at`, in their order. */
export function addPictures(editor: Editor, files: File[], at?: number) {
  const noteId = (editor.storage as unknown as { pictureUploads: { noteId: string } }).pictureUploads.noteId;
  const pos = at ?? editor.state.selection.to; // after what is selected: nothing is replaced by a picture still on its way
  const list = files.map((file) => ({ id: ++count, noteId, file, preview: URL.createObjectURL(file), pos, error: null, url: null }) satisfies Upload);
  for (const u of list) uploads.set(u.id, u);
  redraw(noteId);
  for (const u of list) void send(u);
}

async function fromMenu(editor: Editor, what: "paste" | "file") {
  if (what === "file") return addPictures(editor, await pickPictures());
  const found = await clipboardPictures();
  if (found?.length) addPictures(editor, found);
  else toast(found ? "No picture on the clipboard" : "Press Ctrl+V to paste your screenshot here");
  editor.commands.focus();
}

export const NOTE_PICTURE_EVENT = "ppos:note-picture";

export const PictureUploads = Extension.create<{ noteId: string }, { noteId: string }>({
  name: "pictureUploads",
  priority: 1000, // Enter on a selected picture comes before the usual Enter, which would replace it
  addOptions: () => ({ noteId: "" }),
  addStorage() {
    return { noteId: this.options.noteId };
  },
  addKeyboardShortcuts() {
    const selected = () => {
      const s = this.editor.state.selection;
      return s instanceof NodeSelection && s.node.type.name === "image" ? s : null;
    };
    const lineAfter = () => {
      const s = selected();
      if (!s) return false;
      const { view } = this.editor;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, s.to)));
      return splitBlock(view.state, view.dispatch);
    };
    return {
      Enter: lineAfter,
      "Shift-Enter": lineAfter,
      "Mod-Enter": () => {
        const dom = selected() && this.editor.view.nodeDOM(this.editor.state.selection.from);
        if (!dom) return false;
        (dom as HTMLElement).dispatchEvent(new CustomEvent("ppos:open-picture"));
        return true;
      },
      Tab: () => {
        const first = selected() ? this.editor.view.dom.closest(".note-body")?.querySelector<HTMLElement>(".note-pic-bar button") : null;
        first?.focus();
        return !!first;
      },
    };
  },
  addProseMirrorPlugins() {
    const { noteId } = this.options;
    const editor = this.editor;
    const draw = (doc: Parameters<typeof DecorationSet.create>[0]) =>
      DecorationSet.create(
        doc,
        mine(noteId).map((u) => Decoration.widget(Math.min(u.pos, doc.content.size), () => placeholder(u), { side: -1000 + u.id, key: `${u.id}:${u.error ?? ""}`, ignoreSelection: true, stopEvent: () => true })),
      );
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_, state) => draw(state.doc),
          apply: (tr, set) => {
            const meta = tr.getMeta(key) as Done | true | undefined;
            if (tr.docChanged)
              for (const u of mine(noteId)) {
                const done = typeof meta === "object" ? meta : null;
                // pictures pasted together stay in order: a later one goes after the one just put in at the same place
                if (done && u.pos === done.from && u.id > done.done) u.pos = done.to;
                else u.pos = tr.mapping.map(u.pos, -1); // what is typed at that place goes after the picture
              }
            return tr.docChanged || meta ? draw(tr.doc) : set;
          },
        },
        props: { decorations: (state) => key.getState(state) },
        view: (view) => {
          views.set(noteId, view);
          const menu = (e: Event) => void fromMenu(editor, (e as CustomEvent<"paste" | "file">).detail);
          view.dom.addEventListener(NOTE_PICTURE_EVENT, menu);
          // stored while the note was not shown
          setTimeout(() => mine(noteId).forEach((u) => u.url && !u.error && place(u)), 0);
          return {
            destroy: () => {
              view.dom.removeEventListener(NOTE_PICTURE_EVENT, menu);
              if (views.get(noteId) === view) views.delete(noteId);
            },
          };
        },
      }),
    ];
  },
});
