/** Checking what the local model wrote for a drawing (no React). The model only writes the text form; the same reader as for
 *  typed text decides whether it can be used. */
import { parseDiagram } from "./diagramText";

/** Why a text from the model cannot be used, in words it can be asked again with; null when it can. */
export function unreadable(text: string, current: string): string | null {
  const d = parseDiagram(text);
  const p = d.problems[0];
  if (p) return `Line ${p.line} "${p.text}": ${p.why}`.slice(0, 400);
  if (!d.nodes.length) return "there is no box in it";
  if (!d.edges.length) {
    // boxes without arrows are only right when the drawing had none either (prose reads as one box per line)
    const before = parseDiagram(current);
    if (!before.nodes.length || before.edges.length) return "there is no arrow and no indented list in it";
  }
  return null;
}
