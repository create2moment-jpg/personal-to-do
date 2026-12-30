import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { placeChain, type Property, propsQuery, tableColumns, tablesQuery, type Value, valuesQuery, withChoices } from "../../lib/noteProps";
import { usePeople } from "../../lib/queries";
import { useHomes } from "./MoveDialog";
import { Pop } from "./Pop";
import { ManageProperty, NewProperty } from "./PropertyDialogs";
import { Shown, useSetValue, ValueEditor } from "./PropertyValue";

interface Props {
  note: { id: string; home?: string; project_id?: string | null; area_id?: string | null };
  disabled?: boolean;
}

/** Under a note's title: the values it has, and the empty ones that are columns of the table of its place. */
export function PropertyStrip({ note, disabled }: Props) {
  const { data: defs = [] } = useQuery(propsQuery);
  const { data: said } = useQuery(valuesQuery(note.id));
  const { data: tables = {} } = useQuery(tablesQuery);
  const { data: homes } = useHomes();
  const { data: people = [] } = usePeople();
  const set = useSetValue();
  const [asked, setAsked] = useState<{ note: string; ids: string[] }>({ note: note.id, ids: [] });
  const [editing, setEditing] = useState<{ note: string; id: string; anchor: HTMLElement } | null>(null);
  const [adding, setAdding] = useState<HTMLElement | null>(null);
  const [managing, setManaging] = useState<string | null>(null);

  if (!said || said.sealed) return null;
  const props = defs.map((p) => withChoices(p, [said.choices]));
  const columns = tableColumns(placeChain(note, homes?.areas ?? []), tables, props);
  const extra = asked.note === note.id ? asked.ids : [];
  const has = (p: Property) => said.values[p.id] !== undefined;
  const shown = props.filter((p) => has(p) || columns.includes(p.id) || extra.includes(p.id));
  const rest = props.filter((p) => !shown.includes(p));
  const value = (id: string): Value => said.values[id] ?? null;
  // an editor belongs to the note it was opened on
  const open = editing?.note === note.id ? props.find((p) => p.id === editing.id) : undefined;
  const show = (ids: string[]) => setAsked({ note: note.id, ids: [...extra, ...ids] });

  return (
    <fieldset className="np-strip" disabled={disabled} aria-label="Properties">
      {shown.map((p) => (
        <span key={p.id} className="np-item">
          <button type="button" className="np-name" title={`Change the property “${p.name}”`} onClick={() => setManaging(p.id)}>
            {p.name}
          </button>
          <button type="button" className="np-value" aria-label={`${p.name}: ${has(p) ? "change" : "empty, set"}`} data-prop={p.name} onClick={(e) => setEditing({ note: note.id, id: p.id, anchor: e.currentTarget })}>
            {has(p) ? <Shown prop={p} value={value(p.id)} people={people} /> : <span className="np-none">Empty</span>}
          </button>
        </span>
      ))}
      <button type="button" className="np-add" onClick={(e) => setAdding(adding ? null : e.currentTarget)}>
        <Plus /> Add property
      </button>
      {open && <ValueEditor key={`${note.id}/${open.id}`} note={note.id} prop={open} value={value(open.id)} people={people} anchor={editing!.anchor} onCommit={(v, was) => set(note.id, open, v, was, people)} onClose={() => setEditing(null)} />}
      {adding && (
        <Pop anchor={adding} label="Add property" onClose={() => setAdding(null)}>
          {rest.length > 0 && (
            <div className="np-list">
              {rest.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    show([p.id]);
                    setAdding(null);
                  }}
                >
                  {p.name}
                </button>
              ))}
            </div>
          )}
          <NewProperty
            onMade={(made) => {
              show(made.map((p) => p.id));
              setAdding(null);
            }}
          />
        </Pop>
      )}
      <ManageProperty id={managing} onClose={() => setManaging(null)} />
    </fieldset>
  );
}
