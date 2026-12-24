/**
 * Pictures and files on their way into a note (B-151, B-154). The note's text holds nothing of one until the server has it: a
 * placeholder (a decoration, never saved) marks its place and moves with what is typed. A failed one stays there with
 * "Try again". The files are held in memory only.
 */
import { type Editor, Extension } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { splitBlock } from "@tiptap/pm/commands";
import { canSplit } from "@tiptap/pm/transform";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { captionFor, checkPicture, clipboardPictures, explainKept, isPicture, pickFiles, pickPictures } from "../../lib/noteImages";
import { checkFile, fileLabel, fileMarkdown, fileMenu, isFileAddress, sizeText } from "../../lib/noteFiles";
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

/** As it is written in a note: a picture is shown, a file is a link with its name and size. */
const markdownOf = (file: File, url: string) => (isPicture(file) ? pictureMarkdown(captionFor(file), url) : fileMarkdown(file.name, url, file.size));
const what = (list: Upload[]) => (list.every((u) => isPicture(u.file)) ? "picture" : list.some((u) => isPicture(u.file)) ? "picture and file" : "file");

async function upload(file: File, noteId?: string, tag?: string): Promise<string> {
  if (!isPicture(file)) {
    checkFile(file);
    return (await api.uploadNoteFile(file, noteId)).url;
  }
  await checkPicture(file);
  return (await api.uploadNoteImage(file, noteId, tag)).url;
}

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
  let shown: HTMLElement;
  if (isPicture(u.file)) {
    const img = document.createElement("img");
    img.src = u.preview;
    img.alt = "";
    shown = img;
  } else {
    shown = document.createElement("span");
    shown.className = "note-upload-name";
    shown.textContent = fileLabel(u.file.name);
  }
  const words = document.createElement("span");
  words.textContent = u.error ?? "Uploading…";
  el.append(shown, words);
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
    u.url ||= await upload(u.file, u.noteId);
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
  const node = isPicture(u.file)
    ? schema.nodes.image!.create({ src: u.url, alt: captionFor(u.file) })
    : schema.text(fileLabel(u.file.name), [schema.marks.link!.create({ href: u.url, title: sizeText(u.file.size) })]);
  const from = Math.min(u.pos, doc.content.size);
  const tr = view.state.tr;
  let at = from;
  // each file on a line of its own: after one that is there already, a new line first
  const before = doc.resolve(from).nodeBefore;
  if (!isPicture(u.file) && before && before.marks.some((m) => m.type.name === "link" && isFileAddress(m.attrs.href as string))) {
    const $from = doc.resolve(from);
    const inCell = $from.depth > 1 && /^table(Cell|Header)$/.test($from.node($from.depth - 1).type.name);
    if (!inCell && canSplit(tr.doc, from)) {
      tr.split(from);
      at = from + 2;
    } else {
      tr.insert(from, schema.nodes.hardBreak!.create()); // in a table cell a line break is how lines are kept
      at = from + 1;
    }
  }
  const $at = tr.doc.resolve(at);
  let to: number;
  if ($at.parent.inlineContent && $at.parent.canReplaceWith($at.index(), $at.index(), node.type, node.marks)) {
    tr.insert(at, node);
    to = at + node.nodeSize;
  } else {
    // a code block or between blocks: a line of its own after it
    const after = $at.parent.inlineContent ? $at.after() : at;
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
  const text = list.map((u) => markdownOf(u.file, u.url!)).join("\n\n");
  const kept = list.length === 1 ? `The ${what(list)} is kept: open the note to see it.` : "What you added is kept: open the note to see it.";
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
  const word = what(mine(noteId));
  toast.warning(n === 1 ? `A ${word} was on its way into a deleted note` : `${n} ${word === "picture" ? "pictures" : "files"} were on their way into a deleted note`, {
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
  const title = `${what(list) === "picture" ? "Pictures" : "Files"} from a deleted note`;
  try {
    // it may have been locked after the pictures were pasted: the trash and this browser still know
    const trashed = await api.deletedNotes({ ids: [noteId] });
    const locked = wasLockedNote(noteId) || list.some((u) => u.locked) || trashed.items.some((n) => n.locked);
    // a locked note's pictures go into a locked note, stored encrypted from the first moment
    const empty = locked ? await api.createNote({ title, kind: "general", body: "", locked: true, copy_of: noteId }) : null;
    const text: string[] = [];
    const tags: string[] = []; // uploads made before their note is
    for (const u of list) {
      const done = !locked && u.url;
      const tag = done || empty ? undefined : randomId();
      if (tag) tags.push(tag);
      text.push(markdownOf(u.file, done || (await upload(u.file, empty?.id, tag))));
    }
    const body = text.join("\n\n");
    const made = empty ? await api.updateNote(empty.id, { body, base_rev: empty.rev }) : await api.createNote({ title, kind: "general", body, copy_of: noteId });
    list.forEach(forget);
    for (const tag of tags) void api.claimUpload(tag, made.id).catch(() => undefined);
    void queryClient.invalidateQueries({ queryKey: ["notes"] });
    toast.success(`Note “${title}” made`, { action: { label: "Open", onClick: () => (window.location.hash = `/notes/${made.id}`) } });
  } catch (e) {
    toast.error(`No note was made. The ${what(list) === "picture" ? "pictures" : "files"} are still here.`, { description: (e as Error).message });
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
  explainKept(files);
  for (const u of list) void send(u);
}

async function fromMenu(editor: Editor, from: "paste" | "file" | "attach") {
  if (from === "file") return addPictures(editor, await pickPictures());
  if (from === "attach") return addPictures(editor, await pickFiles());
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
        const { state, view } = this.editor;
        const at = state.selection.$from;
        const href = [...at.marks(), ...(at.nodeAfter?.marks ?? [])].find((m) => m.type.name === "link" && isFileAddress(m.attrs.href as string))?.attrs.href as string | undefined;
        if (href && !selected()) {
          const near = view.domAtPos(at.pos).node;
          const link = (near instanceof Element ? near : near.parentElement)?.closest("a") ?? view.dom.querySelector(`a[href="${href}"]`);
          if (link) return (fileMenu(link as HTMLAnchorElement, true), true);
        }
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
          const menu = (e: Event) => void fromMenu(editor, (e as CustomEvent<"paste" | "file" | "attach">).detail);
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
