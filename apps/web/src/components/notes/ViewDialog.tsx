import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { errorText } from "../../lib/errors";
import { areaRows, type DateField, DATE_RANGES, goneFrom, homeName, type HomeId, type Homes, homesApi, type NoteFilter, type NoteView } from "../../lib/noteHomes";
import { usePeople } from "../../lib/queries";
import type { NoteKind } from "../../lib/types";
import { Dialog } from "../primitives";
import { KIND_META } from "./kinds";
import { refreshHomes } from "./moves";

const HOMES: HomeId[] = ["inbox", "project", "area", "library", "archive"];

/** The "where" part of a filter as one select value, and back. */
const whereOf = (f: NoteFilter) => (f.project_id ? `project:${f.project_id}` : f.area_id ? `area:${f.area_id}` : f.home ? `home:${f.home}` : "");
function fromWhere(v: string): NoteFilter {
  const id = v.slice(v.indexOf(":") + 1);
  if (v.startsWith("project:")) return { home: "project", project_id: id };
  if (v.startsWith("area:")) return { home: "area", area_id: id };
  return v ? { home: id as HomeId } : {};
}

/** Make or change a saved view: a name and what it shows. Stored with the notes, so it is in every backup. */
export function ViewDialog({ view, start, homes, onClose, onSaved }: { view?: NoteView; start: NoteFilter; homes: Homes | undefined; onClose: () => void; onSaved: (v: NoteView) => void }) {
  const qc = useQueryClient();
  const f = view?.filter ?? start;
  const gone = goneFrom(f, homes);
  const { data: people = [] } = usePeople();
  const [name, setName] = useState(view?.name ?? "");
  const [where, setWhere] = useState(whereOf(f));
  const [kind, setKind] = useState<string>(f.kind ?? "");
  const [tags, setTags] = useState((f.tags ?? []).map((t) => `#${t}`).join(" "));
  const [person, setPerson] = useState(f.person_id ?? "");
  const [text, setText] = useState(f.text ?? "");
  const [starred, setStarred] = useState(!!f.starred);
  const [field, setField] = useState<DateField>(f.date_field ?? "updated");
  const [range, setRange] = useState(f.date_range ?? (f.date_from || f.date_to ? "custom" : ""));
  const [from, setFrom] = useState(f.date_from ?? "");
  const [to, setTo] = useState(f.date_to ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!name.trim()) return setError("Give the view a name.");
    const filter: NoteFilter = {
      ...fromWhere(where),
      ...(kind ? { kind: kind as NoteKind } : {}),
      tags: tags
        .split(/[\s,]+/)
        .map((t) => t.replace(/^#+/, "").toLowerCase())
        .filter(Boolean),
      ...(person ? { person_id: person } : {}),
      ...(text.trim() ? { text: text.trim() } : {}),
      ...(starred ? { starred: true } : {}),
      ...(range ? { date_field: field } : {}),
      ...(range === "custom" ? { ...(from ? { date_from: from } : {}), ...(to ? { date_to: to } : {}) } : range ? { date_range: range } : {}),
    };
    setBusy(true);
    try {
      const saved = view ? await homesApi.updateView(view.id, { name: name.trim(), filter }) : await homesApi.addView(name.trim(), filter);
      await qc.refetchQueries({ queryKey: ["notes", "homes"] }); // known before it is shown
      refreshHomes(qc);
      onSaved(saved);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} label={view ? "Edit view" : "New view"} width={560}>
      <form
        className="wg-dialog view-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h3>{view ? "Edit view" : "New view"}</h3>
        <label className="wg-field">
          <span>Name</span>
          <input className="input" data-autofocus autoFocus value={name} maxLength={80} placeholder="For example: Ideas for Q3" onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="wg-row">
          <label className="wg-field">
            <span>Place</span>
            <select className="select" value={where} onChange={(e) => setWhere(e.target.value)}>
              {gone && <option value={whereOf(f)}>(this {gone} is gone)</option>}
              <option value="">Anywhere but the {homeName(homes, "archive")}</option>
              {HOMES.map((h) => (
                <option key={h} value={`home:${h}`}>
                  {homeName(homes, h)}
                </option>
              ))}
              {!!homes?.projects.length && (
                <optgroup label={homeName(homes, "project")}>
                  {homes.projects.map((p) => (
                    <option key={p.id} value={`project:${p.id}`}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {!!homes?.areas.length && (
                <optgroup label={homeName(homes, "area")}>
                  {areaRows(homes.areas).map((a) => (
                    <option key={a.id} value={`area:${a.id}`}>
                      {a.path.join(" › ")}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
          <label className="wg-field">
            <span>Kind</span>
            <select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">Any kind</option>
              {(Object.keys(KIND_META) as NoteKind[]).map((k) => (
                <option key={k} value={k}>
                  {KIND_META[k].label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="wg-row">
          <label className="wg-field">
            <span>Tags (all of them)</span>
            <input className="input" value={tags} placeholder="#work #urgent" onChange={(e) => setTags(e.target.value)} />
          </label>
          <label className="wg-field">
            <span>Person</span>
            <select className="select" value={person} onChange={(e) => setPerson(e.target.value)}>
              <option value="">Anyone</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="wg-field">
          <span>Words in the title or text</span>
          <input className="input" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <div className="wg-row">
          <label className="wg-field">
            <span>Date</span>
            <select className="select" value={range} onChange={(e) => setRange(e.target.value)}>
              <option value="">Any time</option>
              {DATE_RANGES.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
              <option value="custom">Between two days</option>
            </select>
          </label>
          {range && (
            <label className="wg-field">
              <span>The day it was</span>
              <select className="select" value={field} onChange={(e) => setField(e.target.value as DateField)}>
                <option value="updated">last changed</option>
                <option value="created">created</option>
                <option value="opened">last opened</option>
              </select>
            </label>
          )}
        </div>
        {range === "custom" && (
          <div className="wg-row">
            <label className="wg-field">
              <span>From</span>
              <input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="wg-field">
              <span>To</span>
              <input type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
          </div>
        )}
        <label className="view-check">
          <input type="checkbox" checked={starred} onChange={(e) => setStarred(e.target.checked)} /> Only starred notes
        </label>
        {error && (
          <div className="wg-error" role="alert">
            {error}
          </div>
        )}
        <div className="wg-dialog-foot">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {view ? "Save" : "Create view"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
