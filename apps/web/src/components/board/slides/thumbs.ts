import { useEffect, useState } from "react";
import { type BoardItem, type CardRef, slideArea, slides, toSvg } from "../../../lib/board";
import { imageData } from "../../boardExtras";
import { useIcons } from "../../../lib/boardIcons";

/** The pictures on the board as data URLs, for the small slides (an SVG used as an image loads nothing from outside). */
export function usePictures(items: BoardItem[]): Record<string, string> {
  const [pictures, setPictures] = useState<Record<string, string>>({});
  useIcons(items.some((i) => i.style.icon)); // drawn again once the icons are here
  const names = [...new Set(items.filter((i) => i.kind === "image").map((i) => i.text))].sort().join(" ");
  useEffect(() => {
    let gone = false;
    if (names) void imageData(items).then((d) => !gone && setPictures(d));
    return () => void (gone = true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [names]);
  return pictures;
}

/** A small picture of one slide, drawn like the export (only what reaches into the frame is drawn). */
export function thumbOf(items: BoardItem[], refs: Record<string, CardRef>, s: ReturnType<typeof slides>[number], images: Record<string, string>): string {
  const box = slideArea(s);
  const near = items.filter((i) => i.kind === "connector" || (i.kind !== "comment" && i.x < box.x + box.w && i.x + i.w > box.x && i.y < box.y + box.h && i.y + i.h > box.y));
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(toSvg(near, refs, s.title, { box, images }))}`;
}
