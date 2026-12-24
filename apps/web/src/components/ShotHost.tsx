/**
 * A screenshot from anywhere (B-151): Ctrl+V with a picture on the clipboard outside a text field, or "Paste a
 * screenshot", shows it and asks where it goes (a paste on an open board goes straight onto the board). Nothing is sent before that choice; the picture is held in memory only.
 */
import { askBeforeLosing } from "../lib/unsaved";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { errorText } from "../lib/errors";
import { captionFor, checkPicture, clipboardPictures, explainUnsupported, imageFiles, isSvg, pickPictures, unsupportedImages } from "../lib/noteImages";
import { randomId } from "../lib/noteSaver";
import { pictureMarkdown } from "../lib/pictureText";
import { boardTarget, lastNote, offerPictures, PICTURES_EVENT, type PictureTarget, preselect, rememberChoice } from "../lib/pictureTarget";
import { useUi, type ViewId } from "../lib/ui-store";
import { cx, isoDay, isTypingTarget } from "../lib/util";
import { Dialog, Kbd } from "./primitives";
import "../styles/note-pictures.css";

/** Pages that never take part. */
const NEVER: ViewId[] = ["vault", "scratch"];

/** "Paste a screenshot" of Ctrl+K: what is on the clipboard, or the box that waits for it. */
export async function pasteScreenshot(): Promise<void> {
  offerPictures((await clipboardPictures()) ?? []);
}
export async function pictureFromFile(): Promise<void> {
  offerPictures(await pickPictures());
}

export function ShotHost({ view }: { view: ViewId }) {
  const [files, setFiles] = useState<File[] | null>(null); // null: closed
  const [line, setLine] = useState("");
  const [asking, setAsking] = useState(false);
  const open = files !== null;
  const [waiting, setWaiting] = useState(false); // "Add" was asked for before the box knew where a picture can go
  // a picture waiting in the box is in this page only
  useEffect(() => (open ? askBeforeLosing(() => true) : undefined), [open]);
  const now = useRef({ view, open });
  now.current = { view, open };

  useEffect(() => {
    const add = (more: File[]) => setFiles((old) => [...(old ?? []), ...more]);
    const onOffer = (e: Event) => add((e as CustomEvent<File[]>).detail);
    // first of all listeners (capture): the board's own paste would put the picture on the board unasked
    const onPaste = (e: ClipboardEvent) => {
      const pictures = imageFiles(e.clipboardData);
      const odd = unsupportedImages(e.clipboardData);
      if (!pictures.length && !odd.length) return;
      const { view: here, open: shown } = now.current;
      // left to whoever has the focus; if nothing takes it (a pad, a field, Quick capture), it is still said
      const unless = () => void (odd.length && !pictures.length && !e.clipboardData?.getData("text/plain") && setTimeout(() => !e.defaultPrevented && explainUnsupported(odd), 0));
      if (!shown) {
        const target = e.target instanceof Element ? e.target : null;
        if (NEVER.includes(here) || target?.closest(".scratch-panel")) return unless();
        if (isTypingTarget(e.target)) {
          unless();
          // a field that takes no pictures (a title, a note on a board): say so; editors that do take them stop the paste
          if (pictures.length && target?.matches("input, textarea") && !target.closest('[aria-label="Quick capture"]') && !e.clipboardData?.getData("text/plain"))
            setTimeout(() => !e.defaultPrevented && toast("A picture can’t go into this field", { description: "Click outside it and paste again to choose where it goes." }), 0);
          return;
        }
        const dialog = document.querySelector('[role="dialog"]');
        if (dialog && dialog.getAttribute("aria-label") !== "Quick capture") return unless();
        if (!dialog && document.querySelector(".board-stage")) return; // on an open board it goes straight onto it
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      if (pictures.length) add(pictures);
      if (odd.length) explainUnsupported(odd); // a mixed paste: the ones left out are named too
    };
    // a file dropped where nothing takes it would be opened by the browser in place of the app
    const files = (e: DragEvent) => !e.defaultPrevented && !!e.dataTransfer?.types.includes("Files") && !(e.target instanceof HTMLInputElement && e.target.type === "file");
    const onDragOver = (e: DragEvent) => void (files(e) && e.preventDefault());
    const onDrop = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      const odd = [...e.dataTransfer!.files].filter((f) => isSvg(f));
      if (odd.length) explainUnsupported(odd);
      else toast.warning("Nothing was added", { description: "A file can’t be dropped here. Drop it into a note’s text or onto a board." });
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    window.addEventListener(PICTURES_EVENT, onOffer);
    window.addEventListener("paste", onPaste, true);
    return () => {
      window.removeEventListener(PICTURES_EVENT, onOffer);
      window.removeEventListener("paste", onPaste, true);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  const close = () => {
    setFiles(null);
    setWaiting(false);
    setLine("");
    setAsking(false);
  };
  /** Those were added; one pasted while they were on their way stays in the box. */
  const added = (done: File[]) => {
    setFiles((old) => {
      const rest = (old ?? []).filter((f) => !done.includes(f));
      return rest.length ? rest : null;
    });
    setLine("");
    setAsking(false);
  };
  // a typed line is not thrown away by Escape, only by "Discard"
  const leave = () => (waiting ? setWaiting(false) : asking ? setAsking(false) : line.trim() ? setAsking(true) : close());

  return (
    <Dialog open={open} onClose={leave} label="Add a picture" width={520}>
      {files && <Shot files={files} line={line} setLine={(t) => (setLine(t), setAsking(false))} asking={asking} onKeep={() => setAsking(false)} onAdded={added} onClose={close} waiting={waiting} setWaiting={setWaiting} />}
    </Dialog>
  );
}

interface ShotProps {
  files: File[];
  line: string;
  setLine: (t: string) => void;
  asking: boolean;
  onKeep: () => void;
  onAdded: (files: File[]) => void;
  onClose: () => void;
  waiting: boolean;
  setWaiting: (on: boolean) => void;
}

/** One picture with its thumbnail; the address lives as long as the box. */
function Thumb({ file }: { file: File }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return <img src={url} alt={captionFor(file) || "The pasted picture"} />;
}

function Shot({ files, line, setLine, asking, onKeep, onAdded, onClose, waiting, setWaiting }: ShotProps) {
  const ui = useUi();
  const qc = useQueryClient();
  const onBoard = !!boardTarget();
  // the note opened last and today's journal: a locked one is offered only while the lock is open
  const { data: last } = useQuery({ queryKey: ["picture-last"], queryFn: () => (lastNote() ? api.note(lastNote()!).catch(() => null) : null), gcTime: 0, staleTime: 0 });
  const { data: day, isError: noDay } = useQuery({ queryKey: ["picture-day"], queryFn: () => api.today(isoDay()), gcTime: 0, staleTime: 0 });
  const journal = day?.journal;
  const targets: { id: PictureTarget; label: string }[] = [
    ...(onBoard ? [{ id: "board" as const, label: "On this board" }] : []),
    { id: "new", label: "New note" },
    ...(journal?.sealed ? [] : [{ id: "journal" as const, label: "Today’s journal" }]),
    ...(last && !last.sealed && last.id !== journal?.id ? [{ id: "last" as const, label: `“${last.title}”` }] : []),
  ];
  const ready = last !== undefined && (day !== undefined || noDay);
  const [chosen, setChosen] = useState<PictureTarget | null>(null);
  const target = chosen && targets.some((t) => t.id === chosen) ? chosen : preselect(onBoard, targets.map((t) => t.id));
  const [busy, setBusy] = useState(false);
  const askedFor = useRef<PictureTarget>(target);
  const [failed, setFailed] = useState<string | null>(null);
  const sent = useRef(new Map<File, string>()); // stored already: "Try again" does not send it twice
  const placed = useRef(new Set<File>());
  const unclaimed = useRef<string[]>([]); // uploads made before their note is
  const lost = useRef<{ sig: string; title: string; key: string } | null>(null);

  const upload = async (noteId?: string) => {
    const text: string[] = [];
    for (const f of files) {
      let url = sent.current.get(f);
      if (!url) {
        await checkPicture(f);
        const tag = noteId ? undefined : randomId();
        if (tag) unclaimed.current.push(tag);
        url = (await api.uploadNoteImage(f, noteId, tag)).url;
        sent.current.set(f, url);
      }
      text.push(pictureMarkdown(captionFor(f), url));
    }
    return [line.trim(), ...text].filter(Boolean).join("\n\n");
  };

  const run = async (): Promise<boolean> => {
    if (target === "board") {
      const place = boardTarget();
      if (!place) throw new Error("The board can’t be changed just now.");
      for (const [i, f] of files.entries()) {
        if (placed.current.has(f)) continue;
        if (!(await place(f, i === files.length - 1 ? line.trim() : ""))) return false;
        placed.current.add(f);
      }
      return true;
    }
    if (target === "new") {
      const body = await upload();
      const title = line.trim().slice(0, 80) || `Picture ${new Date().toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
      const sig = `${line}\n${body}`; // an answer that was lost: the same key, so no second note
      if (lost.current?.sig !== sig) lost.current = { sig, title, key: randomId() };
      const made = await api.createNote({ title: lost.current.title, kind: "general", body, client_key: lost.current.key });
      for (const tag of unclaimed.current.splice(0)) void api.claimUpload(tag, made.id).catch(() => undefined);
      void qc.invalidateQueries({ queryKey: ["notes"] });
      toast.success(`Note “${made.title}” made`, { action: { label: "Open", onClick: () => ui.navigate("notes", made.id) } });
      return true;
    }
    const note = target === "journal" ? await api.journal(isoDay()) : last!;
    if (note.sealed) throw new Error("That note is locked. Unlock it first.");
    const body = await upload(note.id);
    const { addTextToNote } = await import("./editor/moveTextTo");
    return addTextToNote(body, note, qc, (n) => ui.navigate("notes", n.id), "The picture is still here.");
  };

  const submit = async () => {
    if (busy || !files.length) return;
    if (!ready) {
      askedFor.current = target;
      return setWaiting(true); // not dropped: it is done as soon as it can be
    }
    setBusy(true);
    setFailed(null);
    try {
      if (await run()) {
        rememberChoice(onBoard, target);
        onAdded(files);
      } else setFailed("Not added. The picture is still here.");
    } catch (e) {
      setFailed(`Not added: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  // A waiting "Add" is for the target that was on screen. If what arrives moves the choice, it is not what was asked for.
  useEffect(() => {
    if (!waiting) return;
    if (target !== askedFor.current) return setWaiting(false);
    if (!ready) return;
    setWaiting(false);
    void submit();
  });
  /** Chosen by the person: a waiting "Add" goes there. */
  const choose = (id: PictureTarget) => {
    askedFor.current = id;
    setChosen(id);
  };

  return (
    <form
      className="shot"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {files.length ? (
        <div className="shot-pictures">
          {files.map((f, i) => (
            <Thumb key={i} file={f} />
          ))}
        </div>
      ) : (
        <p className="shot-empty">
          Press <Kbd>Ctrl</Kbd> <Kbd>V</Kbd> to paste your screenshot here, or{" "}
          <button type="button" className="link-btn" onClick={() => void pictureFromFile()}>
            choose a file
          </button>
          .
        </p>
      )}
      <input className="input" data-autofocus value={line} placeholder="A line with it (optional)" aria-label="A line with the picture" onChange={(e) => setLine(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          const at = targets.findIndex((t) => t.id === target);
          choose(targets[(at + (e.key === "ArrowDown" ? 1 : targets.length - 1)) % targets.length]!.id);
        }}
      />
      <fieldset className="shot-targets">
        <legend className="sr-only">Where it goes</legend>
        {targets.map((t) => (
          <label key={t.id} className={cx(t.id === target && "on")}>
            <input type="radio" name="shot-target" checked={t.id === target} onChange={() => choose(t.id)} />
            <span>{t.label}</span>
          </label>
        ))}
      </fieldset>
      {failed && (
        <p className="shot-failed" role="alert">
          {failed}
        </p>
      )}
      {asking ? (
        <div className="shot-foot" role="alertdialog" aria-label="Discard the picture?">
          <span className="grow">Discard the picture and your line?</span>
          <button type="button" className="btn sm primary" autoFocus onClick={onKeep}>
            Keep
          </button>
          <button type="button" className="btn sm danger" onClick={onClose}>
            Discard
          </button>
        </div>
      ) : (
        <div className="shot-foot">
          <span className="grow faint">
            <Kbd>↵</Kbd> add · <Kbd>esc</Kbd> drop
          </span>
          <button className="btn sm primary" disabled={waiting || busy || !files.length}>
            {waiting || busy ? "Adding…" : failed ? "Try again" : "Add"}
          </button>
        </div>
      )}
    </form>
  );
}
