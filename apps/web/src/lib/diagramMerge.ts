/** Two people's changes to the text of one drawing (no React): what changed from `base` to `theirs` is taken into `mine`. */
import { type DiagramEdge, nameKey, parseDiagram, writeDiagram } from "./diagramText";

const id = (e: DiagramEdge) => `${e.from}\u0000${e.to}`;

export function mergeDrawings(base: string, theirs: string, mine: string): string {
  if (mine === base) return theirs;
  if (theirs === base) return mine;
  const [b, t, m] = [parseDiagram(base), parseDiagram(theirs), parseDiagram(mine)];
  const keys = (d: typeof b) => new Set(d.nodes.map((n) => nameKey(n.name)));
  const [bn, tn, mn] = [keys(b), keys(t), keys(m)];
  const nodes = [...m.nodes.filter((n) => tn.has(n.key) || !bn.has(n.key)), ...t.nodes.filter((n) => !bn.has(n.key) && !mn.has(n.key))];
  const there = new Set(nodes.map((n) => n.key));
  const was = new Map(b.edges.map((e) => [id(e), e]));
  const their = new Map(t.edges.map((e) => [id(e), e]));
  const own = new Set(m.edges.map(id));
  const edges = [
    // theirs took it out: gone; theirs changed its label and mine did not: theirs
    ...m.edges.flatMap((e) => {
      const old = was.get(id(e));
      const now = their.get(id(e));
      if (old && !now) return [];
      return [old && now && e.label === old.label ? { ...e, label: now.label } : e];
    }),
    ...t.edges.filter((e) => !was.has(id(e)) && !own.has(id(e))),
  ].filter((e) => there.has(e.from) && there.has(e.to));
  return writeDiagram({ nodes, edges, direction: m.direction === b.direction ? t.direction : m.direction });
}
