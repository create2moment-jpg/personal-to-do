/** The tools of a selected picture in a note (B-151). */
import type { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { AlignCenter, AlignLeft, AlignRight, Captions, Copy, Download, Maximize2, PencilRuler, Replace, ScanText, Trash2 } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { openApiFile, signedUrl } from "../../lib/bind";
import { errorText } from "../../lib/errors";
import { checkPicture, pickPictures } from "../../lib/noteImages";
import { readWords, usePictureReading } from "../../lib/readPicture";
import { cleanCaption, withCaption } from "../../lib/pictureText";
import { cx } from "../../lib/util";
import { NoteMarkup } from "../markup/NoteMarkup";
import { MIN_WIDTH, OPEN_PICTURE_EVENT, type OpenPicture, setPicture } from "./pictureView";

interface Chosen {
  pos: number;
  src: string;
  alt: string;
  width: number | null;
  align: string;
  inTable: boolean;
  top: number;
  left: number;
  /** The width it is shown at, and the widest it can be. */
  shown: number;
  widest: number;
}

function chosen(editor: Editor, wrap: HTMLElement): Chosen | null {
  const s = editor.state.selection;
  if (!(s instanceof NodeSelection) || s.node.type.name !== "image" || !editor.isEditable) return null;
  const dom = editor.view.nodeDOM(s.from) as HTMLElement | null;
  const img = dom?.querySelector("img");
  if (!dom || !img) return null;
  const at = dom.getBoundingClientRect();
  const base = wrap.getBoundingClientRect();
  let inTable = false;
  for (let d = s.$from.depth; d > 0; d--) inTable ||= s.$from.node(d).type.name === "table";
  const { src, alt, width } = s.node.attrs as { src: string; alt?: string | null; width?: number | null };
  return {
    pos: s.from,
    src,
    alt: alt ?? "",
    width: width ?? null,
    align: (s.$from.parent.attrs.textAlign as string | null) || "left",
    inTable,
    top: at.top - base.top,
    left: at.left - base.left,
    shown: Math.round(img.getBoundingClientRect().width),
    widest: Math.round(Math.min(img.naturalWidth || wrap.clientWidth, editor.view.dom.clientWidth)),
  };
}

function align(editor: Editor, pos: number, to: "left" | "center" | "right") {
  const $at = editor.state.doc.resolve(pos);
  const tr = editor.state.tr.setNodeMarkup($at.before(), undefined, { ...$at.parent.attrs, textAlign: to === "left" ? null : to });
  editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)));
}

/** The clipboard takes PNG only, so anything else is drawn into one first. */
async function copyPicture(src: string) {
  const png = (async () => {
    const res = await fetch(await signedUrl(src));
    if (!res.ok) throw new Error("the picture could not be read");
    const blob = await res.blob();
    if (blob.type === "image/png") return blob;
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    return new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("the picture could not be converted"))), "image/png"));
  })();
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    toast.success("Picture copied");
  } catch (e) {
    toast.error("The picture was not copied", { description: errorText(e) });
  }
}

const NOTE_FILE = /^\/api\/notes\/files\/([0-9a-f]{64}\.(?:png|jpg|gif|webp))$/;

/** Behind this app (or inside the text): the page may read it. Pictures from elsewhere are not loaded at all. */
const ours = (src: string) => src.startsWith("/api/") || src.startsWith("data:");
const fileName = (src: string, alt: string) => {
  const ext = /\.(png|jpg|gif|webp)(?:$|\?)/.exec(src)?.[1] ?? "png";
  return `${alt.replace(/[\\/:*?"<>|]/g, " ").trim().slice(0, 80) || "picture"}.${ext}`;
};

export function PictureBar({ editor, noteId, wrap }: { editor: Editor; noteId: string; wrap: RefObject<HTMLDivElement> }) {
  const [pic, setPic] = useState<Chosen | null>(null);
  const [inside, setInside] = useState(true);
  const reading = usePictureReading().data;
  const [caption, setCaption] = useState<string | null>(null);
  const [marking, setMarking] = useState<{ src: string; pos: number } | null>(null);
  /** What the open caption field holds, and whose it is: leaving the field keeps it. */
  const draft = useRef<{ text: string; was: string; pos: number; src: string } | null>(null);
  const keep = useRef<(stay: boolean) => void>(() => {});
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const read = () => setPic(chosen(editor, el));
    const moved = () => {
      setCaption(null);
      read();
    };
    const focus = () => setInside(true);
    // here and not as the form's onBlur: hiding the bar below takes the form away before React would call that
    const blur = (e: FocusEvent) => {
      const form = (e.target as Element).closest(".note-pic-bar form");
      if (form && !form.contains(e.relatedTarget as Node | null)) keep.current(false);
      if (!el.contains(e.relatedTarget as Node | null)) setInside(false);
    };
    editor.on("selectionUpdate", moved);
    editor.on("update", read);
    el.addEventListener("focusin", focus);
    el.addEventListener("focusout", blur);
    el.addEventListener("load", read, true); // the picture arrived: its size is known now
    return () => {
      editor.off("selectionUpdate", moved);
      editor.off("update", read);
      el.removeEventListener("focusin", focus);
      el.removeEventListener("focusout", blur);
      el.removeEventListener("load", read, true);
    };
  }, [editor, wrap]);

  const replace = async (p: Chosen) => {
    const [file] = await pickPictures(false);
    if (!file) return;
    const left = () => toast.warning("The picture was not replaced", { description: "The note was left or the picture removed before the new one was stored.", duration: 10_000 });
    try {
      await checkPicture(file);
      const { url } = await api.uploadNoteImage(file, noteId);
      if (editor.isDestroyed) return void left();
      // typing may have moved it while the file was chosen
      let pos = editor.state.doc.nodeAt(p.pos)?.attrs.src === p.src ? p.pos : -1;
      editor.state.doc.descendants((n, at) => void (pos < 0 && n.type.name === "image" && n.attrs.src === p.src && (pos = at)));
      if (pos >= 0) setPicture(editor, pos, { src: url });
      else left();
    } catch (e) {
      toast.error("Not replaced: the picture is as it was", { description: errorText(e) });
    }
  };

  const tool = (label: string, Icon: typeof Copy, run: () => void, on?: boolean) => (
    <button type="button" className={cx("btn icon sm ghost", on && "on")} aria-label={label} title={label} aria-pressed={on} onMouseDown={(e) => e.preventDefault()} onClick={run}>
      <Icon />
    </button>
  );
  const commit = (stay: boolean) => {
    const d = draft.current;
    draft.current = null;
    setCaption(null);
    const node = d && !editor.isDestroyed ? editor.state.doc.nodeAt(d.pos) : null;
    if (d && node && node.attrs.src === d.src && d.text !== d.was) {
      const attrs = { ...node.attrs, ...withCaption(cleanCaption(d.text), node.attrs) };
      // Enter keeps the picture selected; a click elsewhere keeps the cursor where it went
      if (stay) setPicture(editor, d.pos, attrs);
      else editor.view.dispatch(editor.state.tr.setNodeMarkup(d.pos, undefined, attrs));
    }
    if (stay) editor.commands.focus();
  };
  keep.current = commit;

  return (
    <>
      {marking && <NoteMarkup editor={editor} noteId={noteId} src={marking.src} pos={marking.pos} onClose={() => setMarking(null)} />}
      {pic && inside && (
        <div
          className="note-pic-bar"
          role="toolbar"
          aria-label="Picture"
          style={{ top: pic.top, left: pic.left }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            draft.current = null;
            setCaption(null);
            editor.view.focus(); // at once: an Enter right after it belongs to the text, not to the button left behind
          }}
        >
          {caption !== null ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                commit(true);
              }}
            >
              <input className="input" autoFocus value={caption} aria-label="Caption" placeholder="Caption" onChange={(e) => {
                setCaption(e.target.value);
                if (draft.current) draft.current.text = e.target.value;
              }} />
              <button className="btn sm primary">Set</button>
            </form>
          ) : (
            <>
              {!pic.inTable && (
                <>
                  {tool("Align left", AlignLeft, () => align(editor, pic.pos, "left"), pic.align === "left")}
                  {tool("Align centre", AlignCenter, () => align(editor, pic.pos, "center"), pic.align === "center")}
                  {tool("Align right", AlignRight, () => align(editor, pic.pos, "right"), pic.align === "right")}
                </>
              )}
              <input
                type="range"
                className="note-pic-width"
                aria-label="Picture width"
                title="Width"
                min={MIN_WIDTH}
                max={Math.max(MIN_WIDTH, pic.widest)}
                step={1}
                value={Math.min(pic.width ?? pic.widest, pic.widest)}
                onChange={(e) => {
                  const w = Number(e.target.value);
                  setPicture(editor, pic.pos, { width: w >= pic.widest ? null : w });
                }}
              />
              {tool("Caption", Captions, () => {
                draft.current = { text: pic.alt, was: pic.alt, pos: pic.pos, src: pic.src };
                setCaption(pic.alt);
              })}
              {tool("Open large", Maximize2, () => window.dispatchEvent(new CustomEvent<OpenPicture>(OPEN_PICTURE_EVENT, { detail: { src: pic.src, alt: pic.alt } })))}
              {ours(pic.src) && tool("Copy picture", Copy, () => void copyPicture(pic.src))}
              {ours(pic.src) && tool("Save as file", Download, () => void openApiFile(pic.src, { download: fileName(pic.src, pic.alt) }).catch((e) => toast.error(errorText(e))))}
              {pic.src.startsWith("/api/notes/files/") && tool("Mark up", PencilRuler, () => setMarking({ src: pic.src, pos: pic.pos }))}
              {reading?.available && NOTE_FILE.test(pic.src) && tool("Read the words in this picture", ScanText, () => void readWords("note-files", NOTE_FILE.exec(pic.src)![1]!))}
              {tool("Replace picture", Replace, () => void replace(pic))}
              {tool("Delete picture", Trash2, () => void editor.chain().focus().deleteSelection().run())}
            </>
          )}
        </div>
      )}
    </>
  );
}
