import { useEffect, useRef } from "react";
import { resumeAdds } from "../lib/addsUnderWay";
import { orphans } from "../lib/captureKept";
import { holdRefused, offer } from "../lib/lineQueue";
import { useUi } from "../lib/ui-store";
import { resumeKept } from "../lib/keptFields";

/**
 * Text an earlier visit could not save is sent once the app is up; a quick add goes back into its row, and what quick
 * capture had on its way is offered again.
 */
const resume = () => void Promise.all([resumeKept(), resumeAdds()]);

export function ResumeKept() {
  const { openCapture } = useUi();
  const open = useRef(openCapture);
  open.current = openCapture;
  useEffect(() => {
    const all = () => {
      resume();
      void orphans().then((found) => {
        for (const line of found) {
          holdRefused(line);
          offer(line, `It may not have been saved: “${line.text.slice(0, 200)}”`, () => open.current(line.text));
        }
      });
    };
    all();
    // once more: the page before a reload may not have been gone yet
    const again = setTimeout(all, 5000);
    return () => clearTimeout(again);
  }, []);
  return null;
}
