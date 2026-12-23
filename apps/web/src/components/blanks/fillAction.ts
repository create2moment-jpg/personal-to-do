/** "Fill in" in the button row of a code block that has blanks. */
import { parseBlanks } from "../../lib/blanks";
import { askToFill } from "../../lib/blankEvents";
import type { CodeAction } from "../noteCodeCopy";

export const fillAction: CodeAction = {
  id: "fill",
  label: "Fill in",
  // a flowchart writes {{Text}} for a hexagon
  visible: (code) => !/^\s*(graph|flowchart)\b/.test(code) && parseBlanks(code).length > 0,
  run: (code, anchor) => askToFill({ text: code, locked: !!anchor.closest("[data-secret]") }),
};
