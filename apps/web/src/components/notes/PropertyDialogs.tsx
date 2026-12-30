import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { errorText } from "../../lib/errors";
import { type Property, propsApi, propsQuery, TYPES } from "../../lib/noteProps";
import type { PropertyType } from "../../lib/api.gen";
import { COLORS } from "../../lib/textFormat";
import { tryUndo } from "../../lib/tryUndo";
import { ConfirmDialog } from "../ConfirmDialog";
import { Dialog } from "../primitives";
import { colorStyle } from "./PropertyValue";

/** Read again everything that shows properties or their values. */
export function useFresh() {
  const qc = useQueryClient();
  return () => Promise.all([["note-property-defs"], ["note-props"], ["notes", "table"]].map((queryKey) => qc.invalidateQueries({ queryKey })));
}

const undo = (label: string, run: () => Promise<unknown>) => ({ action: { label: "Undo", onClick: () => tryUndo(run, label) } });

/** The name and type of a new property; on first use the three usual ones in one press. */
export function NewProperty({ onMade }: { onMade: (made: Property[]) => void }) {
  const { data: props } = useQuery(propsQuery);
  const fresh = useFresh();
  const [name, setName] = useState("");
  const [type, setType] = useState<PropertyType>("choice");
  const make = async (run: () => Promise<Property[]>) => {
    try {
      const made = await run();
      await fresh();
      onMade(made);
      if (made.length)
        toast.success(`Added ${made.map((p) => p.name).join(", ")}`, undo("Add property", async () => {
          for (const p of made) await propsApi.remove(p.id);
          await fresh();
        })); // prettier-ignore
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  return (
    <>
      {props?.length === 0 && (
        <button type="button" className="np-starters" onClick={() => void make(propsApi.starters)}>
          <Plus /> Add Status, Owner and Due
        </button>
      )}
      <form
        className="np-new"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void make(async () => [await propsApi.add(name, type)]);
        }}
      >
        <input className="input" aria-label="Name of the new property" placeholder="New property" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        <select className="input" aria-label="Type" value={type} onChange={(e) => setType(e.target.value as PropertyType)}>
          {TYPES.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <button type="submit" className="btn sm primary" disabled={!name.trim()}>
          Add
        </button>
      </form>
    </>
  );
}

/** Rename, change the type or the choices, or remove a property. Every step can be undone from its message. */
export function ManageProperty({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data: props } = useQuery(propsQuery);
  const prop = props?.find((p) => p.id === id);
  return (
    <Dialog open={!!prop} onClose={onClose} label="Property" width={460}>
      {prop && <Manage key={`${prop.id}:${prop.type}`} prop={prop} onClose={onClose} />}
    </Dialog>
  );
}

function Manage({ prop, onClose }: { prop: Property; onClose: () => void }) {
  const fresh = useFresh();
  const [adding, setAdding] = useState("");
  const [removing, setRemoving] = useState<number | null>(null);
  const [leaving, setLeaving] = useState<{ id: string; to: string } | null>(null);
  const run = async (step: () => Promise<unknown>, said?: string, back?: () => Promise<unknown>) => {
    try {
      await step();
      await fresh();
      if (said) toast.success(said, back && undo(said, async () => (await back(), await fresh())));
      return true;
    } catch (e) {
      toast.error(errorText(e));
      await fresh();
      return false;
    }
  };
  const rename = (name: string) => {
    if (name.trim() && name.trim() !== prop.name) void run(() => propsApi.update(prop.id, { name }), `Renamed to “${name.trim()}”`, () => propsApi.update(prop.id, { name: prop.name }));
  };
  const options = prop.options.filter((o) => !o.gone);
  return (
    <div className="wg-dialog np-manage">
      <h3>Property</h3>
      <label className="wg-field">
        <span>Name</span>
        <input className="input" defaultValue={prop.name} maxLength={60} onBlur={(e) => rename(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
      </label>
      <label className="wg-field">
        <span>Type</span>
        <select
          className="input"
          value={prop.type}
          onChange={(e) => {
            const type = e.target.value as PropertyType;
            void run(() => propsApi.update(prop.id, { type }), `“${prop.name}” is now ${TYPES.find(([t]) => t === type)![1]}`, () => propsApi.update(prop.id, { type: prop.type }));
          }}
        >
          {TYPES.map(([t, label]) => (
            <option key={t} value={t}>
              {label}
            </option>
          ))}
        </select>
        <small className="faint">Text and choice turn into each other. Other changes work while no note has a value.</small>
      </label>
      {prop.type === "choice" && (
        <div className="wg-field" role="group" aria-label="Choices">
          <span>Choices</span>
          {options.map((o) => (
            <div key={o.id} className="np-option">
              <span className="np-dot" style={colorStyle(o.color)} aria-hidden />
              <input
                className="input"
                aria-label={`Name of choice ${o.name}`}
                defaultValue={o.name}
                maxLength={60}
                onBlur={(e) => {
                  const name = e.target.value.trim();
                  if (name && name !== o.name) void run(() => propsApi.updateOption(prop.id, o.id, { name }), `Renamed to “${name}”`, () => propsApi.updateOption(prop.id, o.id, { name: o.name }));
                }}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
              <select className="input" aria-label={`Colour of ${o.name}`} value={o.color} onChange={(e) => void run(() => propsApi.updateOption(prop.id, o.id, { color: e.target.value }))}>
                {COLORS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
              <button type="button" className="btn icon sm ghost" aria-label={`Remove choice ${o.name}`} onClick={() => setLeaving({ id: o.id, to: "" })}>
                <Trash2 />
              </button>
            </div>
          ))}
          <form
            className="np-option"
            onSubmit={(e) => {
              e.preventDefault();
              if (!adding.trim()) return;
              void run(() => propsApi.addOption(prop.id, adding, COLORS[prop.options.length % COLORS.length]!.id)).then((ok) => ok && setAdding(""));
            }}
          >
            <input className="input" aria-label="New choice" placeholder="New choice" maxLength={60} value={adding} onChange={(e) => setAdding(e.target.value)} />
            <button type="submit" className="btn sm" disabled={!adding.trim()}>
              <Plus /> Add
            </button>
          </form>
        </div>
      )}
      <div className="wg-dialog-foot np-foot">
        <button type="button" className="btn ghost danger" onClick={() => void propsApi.use(prop.id).then(({ notes }) => setRemoving(notes), (e: unknown) => toast.error(errorText(e)))}>
          <Trash2 /> Remove property
        </button>
        <button type="button" className="btn primary" onClick={onClose}>
          Done
        </button>
      </div>
      <ConfirmDialog
        open={removing !== null}
        title={`Remove “${prop.name}”?`}
        danger
        confirmLabel="Remove"
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          setRemoving(null);
          if (await run(() => propsApi.remove(prop.id), `Removed “${prop.name}”`, () => propsApi.restore(prop.id))) onClose();
        }}
      >
        {removing === 0 ? "No note has a value for it." : `${removing} ${removing === 1 ? "note has" : "notes have"} a value for it (not counting the trash). Undo brings the property and the values back.`}
      </ConfirmDialog>
      <ConfirmDialog
        open={!!leaving}
        title={`Remove the choice “${options.find((o) => o.id === leaving?.id)?.name ?? ""}”?`}
        danger
        confirmLabel="Remove"
        onClose={() => setLeaving(null)}
        onConfirm={async () => {
          const { id, to } = leaving!;
          setLeaving(null);
          const option = prop.options.find((o) => o.id === id)!;
          let changed: string[] = [];
          await run(
            async () => (changed = (await propsApi.removeOption(prop.id, id, to || null)).changed),
            "Choice removed",
            () => propsApi.restoreOption(prop.id, option, changed, to || null),
          );
        }}
      >
        <label className="wg-field">
          <span>Notes that have it get</span>
          <select className="input" value={leaving?.to ?? ""} onChange={(e) => setLeaving(leaving && { ...leaving, to: e.target.value })}>
            <option value="">No value</option>
            {options
              .filter((o) => o.id !== leaving?.id)
              .map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
          </select>
        </label>
      </ConfirmDialog>
    </div>
  );
}
