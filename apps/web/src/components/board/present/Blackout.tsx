import { useEffect, useRef, useState } from "react";
import { pressed } from "../../../lib/keymap";

const MODIFIERS = ["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"];

/** `B` while presenting: a black screen, so the room looks at the speaker. Any key or a click brings the slide back as it was;
 *  that key or click does nothing else, so nothing advances unseen. */
export function Blackout() {
  const [black, setBlack] = useState(false);
  const on = useRef(black);
  on.current = black;
  useEffect(() => {
    // before every other listener for keys: while the screen is black the key is only for coming back
    const onKey = (e: KeyboardEvent) => {
      if (MODIFIERS.includes(e.key)) return;
      const toggles = pressed(e, "present.black");
      if (!toggles && (e.ctrlKey || e.metaKey || e.altKey)) return; // the browser's and the system's own keys
      if (!on.current && !toggles) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      on.current = !on.current;
      setBlack(on.current);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <>
      <span className="sr-only" role="status">
        {black ? "Black screen. Any key or a click brings the slide back." : ""}
      </span>
      {black && <div className="b-blackout" aria-hidden onPointerDown={(e) => e.stopPropagation()} onClick={() => setBlack(false)} />}
    </>
  );
}
