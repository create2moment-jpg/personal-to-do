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
import { captionFor, checkPicture, clipboardPictures, pickPictures } from "../../lib/noteImages";
import { onUnlocked } from "../../lib/lock";
import { pictureMarkdown } from "../../lib/pictureText";
import { randomId, wasLockedNote } from "../../lib/noteSaver";
import { keys, queryClient } from "../../lib/queries";
import type { Note } from "../../lib/types";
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
  /** The note is locked: the picture only ever goes to a locked one. */
  locked: boolean;
}

const uploads = new Map<number, Upload>();
const views = new Map<string, EditorView>();
/** Notes deleted here, and notes whose pictures are being added from outside. */
const deleted = new Set<string>();
const appending = new Set<string>();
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
    if (!u.url) {
      await checkPicture(u.file);
      u.url = (await api.uploadNoteImage(u.file, u.noteId)).url;
    }
  } catch (e) {
    const status = (e as { status?: number } | null)?.status;
    u.error = status === undefined && e instanceof TypeError ? "Not added: Personal OS can’t be reached." : `Not added: ${(e as Error).message}`;
    redraw(u.noteId);
    placeNext(u.noteId);
    void appendLater(u.noteId); // others of a note left meanwhile do not wait for this one
    return void orphaned(u.noteId);
  }
  place(u);
}

/** The picture is stored: it goes where its placeholder is. */
function place(u: Upload) {
  if (!uploads.has(u.id) || !u.url) return;
  if (deleted.has(u.noteId)) return void orphaned(u.noteId);
  if (appending.has(u.noteId)) return void setTimeout(() => place(u), 300);
  const view = views.get(u.noteId);
  if (!view) return void appendLater(u.noteId);
  if (!view.editable) return void setTimeout(() => place(u), 300); // the note is held: its text is on the way elsewhere
  // in the order they were pasted: a later one waits for those before it (a failed one is not waited for)
  if (mine(u.noteId).find((x) => !x.error) !== u) return;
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
  placeNext(u.noteId);
}

/** The first one still to go in, when it is stored already. */
function placeNext(noteId: string) {
  const next = mine(noteId).find((x) => !x.error);
  if (next?.url) place(next);
}

/**
 * The note was left before its pictures were stored: they go to its end together, in their order, in one step (one per
 * picture at once would change the note under each other).
 */
async function appendLater(noteId: string) {
  if (appending.has(noteId) || views.has(noteId) || deleted.has(noteId)) return;
  const list = mine(noteId).filter((u) => !u.error);
  if (!list.length || list.some((u) => !u.url)) return; // the last one to be stored calls again
  appending.add(noteId);
  const { addTextToNote } = await import("./moveTextTo");
  const text = list.map((u) => pictureMarkdown(captionFor(u.file), u.url!)).join("\n\n");
  const kept = list.length === 1 ? "The picture is kept: open the note to see it." : "The pictures are kept: open the note to see them.";
  const added = await addTextToNote(text, { id: noteId }, queryClient, (n) => (window.location.hash = `/notes/${n.id}`), kept);
  appending.delete(noteId);
  if (added) {
    list.forEach(forget);
    redraw(noteId);
    return void appendLater(noteId); // pasted meanwhile
  }
  for (const u of list) u.error = "Not added yet.";
  redraw(noteId);
  void orphaned(noteId);
}

export function noteDeleted(noteId: string) {
  deleted.add(noteId);
  void orphaned(noteId);
}

/** Pictures on their way into a note that is gone have no place to show themselves: ask what becomes of them. */
async function orphaned(noteId: string) {
  if (!mine(noteId).length) return;
  try {
    await api.note(noteId);
    return;
  } catch (e) {
    if ((e as { status?: number }).status !== 404) return;
  }
  const n = mine(noteId).length;
  if (!n) return;
  toast.warning(n === 1 ? "A picture was on its way into a deleted note" : `${n} pictures were on their way into a deleted note`, {
    id: `orphan-${noteId}`,
    duration: Infinity,
    action: { label: n === 1 ? "Put it in a new note" : "Put them in a new note", onClick: () => void newNoteFor(noteId) },
    cancel: {
      label: n === 1 ? "Drop it" : "Drop them",
      onClick: () => {
        mine(noteId).forEach(forget);
        redraw(noteId);
      },
    },
  });
}

async function newNoteFor(noteId: string) {
  const list = mine(noteId);
  const title = "Pictures from a deleted note";
  try {
    // it may have been locked after the pictures were pasted: the trash and this browser still know
    const trashed = await api.deletedNotes({ ids: [noteId] });
    const locked = wasLockedNote(noteId) || list.some((u) => u.locked) || trashed.items.some((n) => n.locked);
    // a locked note's pictures go into a locked note, stored encrypted from the first moment
    const empty = locked ? await api.createNote({ title, kind: "general", body: "", locked: true }) : null;
    const text: string[] = [];
    const tags: string[] = []; // uploads made before their note is
    for (const u of list) {
      const tag = !locked && u.url ? null : empty ? null : randomId();
      if (tag) tags.push(tag);
      text.push(pictureMarkdown(captionFor(u.file), !locked && u.url ? u.url : (await api.uploadNoteImage(u.file, empty?.id, tag ?? undefined)).url));
    }
    const body = text.join("\n\n");
    const made = empty ? await api.updateNote(empty.id, { body, base_rev: empty.rev }) : await api.createNote({ title, kind: "general", body });
    list.forEach(forget);
    for (const tag of tags) void api.claimUpload(tag, made.id).catch(() => undefined);
    void queryClient.invalidateQueries({ queryKey: ["notes"] });
    toast.success(`Note “${title}” made`, { action: { label: "Open", onClick: () => (window.location.hash = `/notes/${made.id}`) } });
  } catch (e) {
    toast.error("No note was made. The pictures are still here.", { description: (e as Error).message });
    void orphaned(noteId);
  }
}

/** Put pictures into the note of this editor at the cursor, or at `at`, in their order. */
export function addPictures(editor: Editor, files: File[], at?: number) {
  const noteId = (editor.storage as unknown as { pictureUploads: { noteId: string } }).pictureUploads.noteId;
  const pos = at ?? editor.state.selection.to; // after what is selected: nothing is replaced by a picture still on its way
  const locked = !!queryClient.getQueryData<Note>(keys.note(noteId))?.locked;
  const list = files.map((file) => ({ id: ++count, noteId, file, preview: URL.createObjectURL(file), pos, error: null, url: null, locked }) satisfies Upload);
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
          deleted.delete(noteId); // shown again: it was brought back
          const menu = (e: Event) => void fromMenu(editor, (e as CustomEvent<"paste" | "file">).detail);
          view.dom.addEventListener(NOTE_PICTURE_EVENT, menu);
          // stored while the note was not shown
          setTimeout(() => placeNext(noteId), 0);
          return {
            destroy: () => {
              view.dom.removeEventListener(NOTE_PICTURE_EVENT, menu);
              if (views.get(noteId) === view) views.delete(noteId);
              setTimeout(() => void appendLater(noteId), 0); // stored already, waiting for a note that was held
            },
          };
        },
      }),
    ];
  },
});
