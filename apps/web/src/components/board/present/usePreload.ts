import { useEffect } from "react";
import { getBind, signedUrl } from "../../../lib/bind";

/** Fetch pictures of the board before they are shown. They are kept here, not in the page, until the slide is left. */
export function usePreload(names: string[]) {
  const key = names.join("\n");
  useEffect(() => {
    if (!key) return;
    let live = true;
    const kept: HTMLImageElement[] = [];
    for (const name of key.split("\n")) {
      const path = `/api/boards/files/${name}`;
      void (getBind() ? signedUrl(path) : Promise.resolve(path)).then((url) => {
        if (!live) return;
        const img = new Image();
        img.src = url;
        kept.push(img);
      }, () => undefined);
    }
    return () => {
      live = false;
      kept.length = 0;
    };
  }, [key]);
}
