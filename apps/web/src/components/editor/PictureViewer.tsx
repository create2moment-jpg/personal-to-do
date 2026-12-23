/** A picture of a note, large, with zoom (B-151). Mounted once on the Notes page. */
import { Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSignedUrl } from "../../lib/bind";
import { cx } from "../../lib/util";
import { Dialog } from "../primitives";
import { OPEN_PICTURE_EVENT, type OpenPicture } from "./pictureView";

export function PictureViewer() {
  const [shown, setShown] = useState<OpenPicture | null>(null);
  useEffect(() => {
    const on = (e: Event) => setShown((e as CustomEvent<OpenPicture>).detail);
    window.addEventListener(OPEN_PICTURE_EVENT, on);
    return () => window.removeEventListener(OPEN_PICTURE_EVENT, on);
  }, []);
  return (
    <Dialog open={!!shown} onClose={() => setShown(null)} label="Picture" width={1600}>
      {shown && <Large key={shown.src} shown={shown} onClose={() => setShown(null)} />}
    </Dialog>
  );
}

const STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];

function Large({ shown, onClose }: { shown: OpenPicture; onClose: () => void }) {
  const url = useSignedUrl(shown.src);
  const [zoom, setZoom] = useState<number | null>(null); // null: fits the window
  const img = useRef<HTMLImageElement>(null);
  const by = (dir: 1 | -1) => {
    const now = zoom ?? (img.current ? img.current.clientWidth / (img.current.naturalWidth || 1) : 1);
    const next = dir > 0 ? STEPS.find((s) => s > now + 0.01) : [...STEPS].reverse().find((s) => s < now - 0.01);
    if (next) setZoom(next);
  };
  return (
    <div
      className="note-viewer"
      onKeyDown={(e) => {
        if (e.key === "+" || e.key === "=") by(1);
        else if (e.key === "-") by(-1);
        else if (e.key === "0") setZoom(null);
        else return;
        e.preventDefault();
      }}
    >
      <div className="note-viewer-top">
        <span className="grow">{shown.alt}</span>
        <button className="btn icon sm ghost" aria-label="Zoom out" title="Zoom out (−)" onClick={() => by(-1)}>
          <Minus />
        </button>
        <button className="btn sm ghost" title="Fit to the window (0)" onClick={() => setZoom(null)}>
          {zoom === null ? "Fit" : `${Math.round(zoom * 100)}%`}
        </button>
        <button className="btn icon sm ghost" data-autofocus aria-label="Zoom in" title="Zoom in (+)" onClick={() => by(1)}>
          <Plus />
        </button>
        <button className="btn sm" onClick={onClose}>
          Close
        </button>
      </div>
      <div className={cx("note-viewer-stage", zoom === null && "fit")} tabIndex={0} aria-label="Picture, scrollable">
        {url && <img ref={img} src={url} alt={shown.alt} style={zoom === null ? undefined : { width: (img.current?.naturalWidth ?? 0) * zoom || undefined, maxWidth: "none" }} />}
      </div>
    </div>
  );
}
