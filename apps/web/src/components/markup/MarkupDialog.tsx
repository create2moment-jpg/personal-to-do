/** Mark up a picture (B-131): crop, black out, box, arrow, numbers, text. Saving makes a new picture; the original stays
 *  stored until it is removed for good, and that is said here. */
import { ArrowUpRight, Crop, ListOrdered, Square, SquareSlash, Type, Undo2 } from "lucide-react";
import { type PointerEvent as ReactPointerEvent, type SyntheticEvent, useEffect, useRef, useState } from "react";
import { request } from "../../lib/api";
import { apiFetch } from "../../lib/bind";
import { errorText } from "../../lib/errors";
import { saveAllWindows } from "../../lib/saveTabs";
import { changed, coverBlocks, drawMarks, type Edit, type Mark, NO_EDIT, type Point, rectOf, render, unitOf, usedByWords } from "../../lib/markup";
import { cx } from "../../lib/util";
import { askBeforeLosing } from "../../lib/unsaved";
import "../../styles/markup.css";
import { Dialog } from "../primitives";

export interface MarkupTarget {
  where: "notes" | "boards";
  /** The stored picture's name. */
  name: string;
  /** The note or board it is in. */
  owner: string;
  /** Store the new picture and put it where the old one was. Returns why the note or board holding it is not saved yet. */
  save: (picture: Blob, size: { w: number; h: number; was: { w: number; h: number } }) => Promise<string | void>;
}

const TOOLS = [
  ["crop", "Crop", Crop],
  ["black", "Black out", SquareSlash],
  ["box", "Box", Square],
  ["arrow", "Arrow", ArrowUpRight],
  ["number", "Number", ListOrdered],
  ["text", "Text", Type],
] as const;
type Tool = (typeof TOOLS)[number][0];

export function MarkupDialog({ target, onClose }: { target: MarkupTarget; onClose: () => void }) {
  const [edit, setEdit] = useState<Edit>(NO_EDIT);
  const [step, setStep] = useState<"edit" | "saved">("edit");
  const [unsaved, setUnsaved] = useState<string | null>(null);
  // nothing is lost by a stray Escape or a click outside once there are marks
  const close = () => (step === "saved" || !changed(edit)) && onClose();
  // marks and placed words are in this page only until "Save"
  const marked = step === "edit" && changed(edit);
  useEffect(() => (marked ? askBeforeLosing(() => true) : undefined), [marked]);
  const quiet = (e: SyntheticEvent) => e.stopPropagation();
  return (
    // the dialog is drawn elsewhere, but React would still hand its events to the board or note behind
    <div className="markup-host" onPointerDown={quiet} onPointerMove={quiet} onPointerUp={quiet} onClick={quiet} onDoubleClick={quiet} onContextMenu={quiet} onDrop={quiet} onPaste={quiet} onKeyDown={(e) => e.key !== "Escape" && e.stopPropagation()}>
      <Dialog open onClose={close} label="Mark up picture" width={1200}>
        {step === "edit" ? <Editor target={target} edit={edit} setEdit={setEdit} onCancel={onClose} onSaved={(why) => (setUnsaved(why), setStep("saved"))} /> : <Original target={target} unsaved={unsaved} onClose={onClose} />}
      </Dialog>
    </div>
  );
}

function Editor({ target, edit, setEdit, onCancel, onSaved }: { target: MarkupTarget; edit: Edit; setEdit: (e: Edit) => void; onCancel: () => void; onSaved: (unsaved: string | null) => void }) {
  const [source, setSource] = useState<ImageBitmap | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("black");
  const [label, setLabel] = useState("");
  const [drag, setDrag] = useState<{ a: Point; b: Point } | null>(null);
  const [busy, setBusy] = useState(false);
  const past = useRef<Edit[]>([]);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await apiFetch(`/api/${target.where}/files/${target.name}`);
        if (!res.ok) throw new Error("the picture could not be read");
        const made = await createImageBitmap(await res.blob());
        if (live) setSource(made);
        else made.close();
      } catch (e) {
        if (live) setFailed(errorText(e));
      }
    })();
    return () => void (live = false);
  }, [target]);
  // nothing of the picture stays behind (a lock that closes takes the dialog with it)
  useEffect(() => () => source?.close(), [source]);

  const next = (e: Edit) => {
    past.current.push(edit);
    setEdit(e);
  };
  const undo = () => {
    const back = past.current.pop();
    if (back) setEdit(back);
  };

  const during = (a: Point, b: Point): Mark | null => {
    if (tool === "arrow") return { type: "arrow", from: a, to: b };
    if (tool === "black" || tool === "box") return { type: tool, rect: rectOf(a, b) };
    return null;
  };

  useEffect(() => {
    const el = canvas.current;
    if (!el || !source) return;
    el.width = source.width;
    el.height = source.height;
    const g = el.getContext("2d")!;
    g.drawImage(source, 0, 0);
    const going = drag && during(drag.a, drag.b);
    drawMarks(g, coverBlocks(going ? [...edit.marks, going] : edit.marks, /\.jpg$/.test(target.name)), 0, 0, 1, unitOf(source.width, source.height));
    const crop = drag && tool === "crop" ? rectOf(drag.a, drag.b) : edit.crop;
    if (crop) {
      g.fillStyle = "rgba(0,0,0,0.55)";
      g.beginPath();
      g.rect(0, 0, el.width, el.height);
      g.rect(crop.x, crop.y, crop.w, crop.h);
      g.fill("evenodd");
    }
  });

  const at = (e: ReactPointerEvent): Point => {
    const r = canvas.current!.getBoundingClientRect();
    const inside = (v: number, most: number) => Math.max(0, Math.min(most, v));
    return { x: inside(((e.clientX - r.left) / r.width) * source!.width, source!.width), y: inside(((e.clientY - r.top) / r.height) * source!.height, source!.height) };
  };

  const save = async () => {
    if (!source || busy) return;
    setBusy(true);
    try {
      const picture = await render(source, edit, /\.jpg$/.test(target.name));
      const made = await createImageBitmap(picture);
      onSaved((await target.save(picture, { w: made.width, h: made.height, was: { w: source.width, h: source.height } })) || null);
    } catch (e) {
      setFailed(errorText(e));
      setBusy(false);
    }
  };

  return (
    <div
      className="markup"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !(e.target instanceof HTMLInputElement)) {
          e.preventDefault();
          undo();
        }
      }}
    >
      <div className="markup-tools" role="toolbar" aria-label="Markup tools">
        {TOOLS.map(([id, name, Icon]) => (
          <button key={id} type="button" className={cx("btn sm ghost", tool === id && "on")} aria-pressed={tool === id} onClick={() => setTool(id)}>
            <Icon /> {name}
          </button>
        ))}
        <button type="button" className="btn sm ghost" disabled={!changed(edit)} onClick={undo}>
          <Undo2 /> Undo
        </button>
        {tool === "text" && <input className="input" autoFocus value={label} aria-label="Words to place" placeholder="Words, then click the picture" onChange={(e) => setLabel(e.target.value)} />}
      </div>
      {failed && <p role="alert">{failed}</p>}
      <div className="markup-stage">
        <canvas
          ref={canvas}
          aria-label="Picture being marked up"
          onPointerDown={(e) => {
            if (!source || e.button !== 0) return;
            const p = at(e);
            if (tool === "number") next({ ...edit, marks: [...edit.marks, { type: "number", at: p }] });
            else if (tool === "text") {
              if (label.trim()) next({ ...edit, marks: [...edit.marks, { type: "text", at: p, text: label.trim() }] });
            } else {
              e.currentTarget.setPointerCapture(e.pointerId);
              setDrag({ a: p, b: p });
            }
          }}
          onPointerMove={(e) => drag && setDrag({ a: drag.a, b: at(e) })}
          onPointerCancel={() => setDrag(null)}
          onPointerUp={(e) => {
            if (!drag) return;
            const b = at(e);
            setDrag(null);
            if (Math.hypot(b.x - drag.a.x, b.y - drag.a.y) < 4) return;
            const mark = during(drag.a, b);
            next(mark ? { ...edit, marks: [...edit.marks, mark] } : { ...edit, crop: rectOf(drag.a, b) });
          }}
        />
      </div>
      <p className="muted small">
        Saving makes a new picture. What is blacked out or cut off is not in it. The original stays stored until you remove it.
        {/\.gif$/.test(target.name) && " A moving picture becomes a still one."}
      </p>
      <div className="markup-foot">
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn primary" disabled={!source || !changed(edit) || busy} onClick={() => void save()}>
          Save marked-up picture
        </button>
      </div>
    </div>
  );
}

/** After saving: the original is still there, and can be removed for good. */
function Original({ target, unsaved, onClose }: { target: MarkupTarget; unsaved: string | null; onClose: () => void }) {
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stays, setStays] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const thing = target.where === "notes" ? "note" : "board";

  const remove = async () => {
    setBusy(true);
    setStays(null);
    try {
      // what any window here still holds is stored first, so that a use that was only typed counts
      const unsaved = await saveAllWindows();
      if (unsaved) return setStays(`not everything is saved yet: ${unsaved}`);
      // the note or board may not be saved yet: it is then still a user of the original for a moment
      for (let tries = 0; ; tries++) {
        const r = await request<{ removed: boolean; used_by: string[] }>("POST", "/api/pictures/remove-original", { where: target.where, name: target.name, owner_id: target.owner });
        if (r.removed) return setGone(true);
        if (tries >= 16 || r.used_by.some((u) => u !== `this ${thing}`)) return setStays(usedByWords(r.used_by));
        await new Promise((done) => setTimeout(done, 500));
      }
    } catch (e) {
      setStays(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (unsaved)
    return (
      <div className="markup">
        <h3>Not saved yet</h3>
        <p role="alert">{unsaved}</p>
        <div className="markup-foot">
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    );
  return (
    <div className="markup">
      <h3>Saved</h3>
      {gone ? (
        <p role="status">The original picture was removed for good. Backups made before still hold it.</p>
      ) : (
        <p>
          <strong>The original picture is still stored</strong> on this computer, with everything you blacked out or cut off.
        </p>
      )}
      {asked && !gone && (
        <p>
          Remove it for good? Undo or an older version of this {thing} cannot bring the unmarked picture back: they will show a gap. Backups made before still hold it.
        </p>
      )}
      {stays && <p role="alert">Not removed: {stays}.</p>}
      <div className="markup-foot">
        <button type="button" className="btn" onClick={onClose}>
          {gone ? "Close" : "Keep the original"}
        </button>
        {!gone && (
          <button type="button" className="btn danger" disabled={busy} onClick={() => (asked ? void remove() : setAsked(true))}>
            {asked ? "Yes, remove it for good" : "Remove the original for good"}
          </button>
        )}
      </div>
    </div>
  );
}
