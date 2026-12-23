/** "Take in their changes" (no React): what another window did to a drawing, brought into the text being written. No other
 *  line is touched: their new lines are added at the end, and lines naming boxes they removed lose those names. */
import { type DiagramEdge, parseDiagram, removeBoxes, writeDiagram } from "./diagramText";

const id = (e: DiagramEdge) => `${e.from}\u0000${e.to}`;

export function takeIn(mine: string, base: string, theirs: string): string {
  const [b, t] = [parseDiagram(base), parseDiagram(theirs)];
  const keys = (d: typeof b) => new Set(d.nodes.map((n) => n.key));
  const [bn, tn] = [keys(b), keys(t)];
  const gone = new Set([...bn].filter((k) => !tn.has(k)));
  const left = gone.size ? removeBoxes(mine, gone) : mine;
  const m = parseDiagram(left);
  const was = new Map(b.edges.map((e) => [id(e), e]));
  const own = new Map(m.edges.map((e) => [id(e), e]));
  // arrows that are new with them, and labels they changed and I did not
  const edges = t.edges.filter((e) => {
    const old = was.get(id(e));
    const now = own.get(id(e));
    return old ? e.label !== old.label && !!e.label && now?.label === old.label : !now;
  });
  const used = new Set(edges.flatMap((e) => [e.from, e.to]));
  const mn = keys(m);
  const nodes = t.nodes.filter((n) => used.has(n.key) || (!bn.has(n.key) && !mn.has(n.key)));
  const added = writeDiagram({ nodes, edges, direction: null });
  if (!added) return left;
  return left.trim() ? `${left.replace(/\n+$/, "")}\n${added}` : added;
}
