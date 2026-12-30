import { useQueryClient } from "@tanstack/react-query";
import { Check, Plus } from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "../../lib/api";
import type { NoteValuesOut } from "../../lib/api.gen";
import { errorText } from "../../lib/errors";
import { parseNumber, PROPS_KEY, propsApi, type Person, type Property, type Row, type Value, valueText } from "../../lib/noteProps";
import { COLORS } from "../../lib/textFormat";
import { tryUndo } from "../../lib/tryUndo";
import { cx } from "../../lib/util";
import { DateField, isPlausibleDate } from "../DateField";
import { Pop } from "./Pop";

export const colorStyle = (color: string): CSSProperties => {
  const c = COLORS.find((x) => x.id === color) ?? COLORS[0];
  return { "--np-light": c.light, "--np-dark": c.dark } as CSSProperties;
};

/** A value as it is shown: a choice in its colour, anything else in words. */
export function Shown({ prop, value, people }: { prop: Property; value: Value | undefined; people: Person[] }) {
  if (value === undefined || value === null) return null;
  if (prop.type === "choice")
    return (
      <span className="np-chip" style={colorStyle(prop.options.find((o) => o.id === value)?.color ?? "gray")}>
        {valueText(prop, value, people)}
      </span>
    );
  return <span className="np-text">{valueText(prop, value, people)}</span>;
}

const queue = new Map<string, Promise<unknown>>();
// what was typed and not saved, to try again: the editor opens with it
const unsaved = new Map<string, string>();
const typedType = (p: Property) => p.type === "text" || p.type === "number" || p.type === "date";

/**
 * Saves one value by its own request, showing it at once. Requests for the same value go out one after another, so that
 * each names the value the one before it left. When something else is stored by now, nothing is written and what is
 * there is shown.
 */
export function useSetValue() {
  const qc = useQueryClient();
  const show = useCallback(
    (note: string, id: string, value: Value) => {
      const put = (values: Record<string, Value>) => {
        const next = { ...values };
        if (value === null) delete next[id];
        else next[id] = value;
        return next;
      };
      qc.setQueryData<NoteValuesOut>(["note-props", note], (old) => old && { ...old, values: put(old.values) });
      qc.setQueriesData<Row[]>({ queryKey: ["notes", "table"] }, (old) => old?.map((r) => (r.id === note ? { ...r, values: put(r.values) } : r)));
    },
    [qc],
  );
  return useCallback(
    (note: string, prop: Property, value: Value, was: Value, people: Person[]) => {
      const key = `${note}/${prop.id}`;
      // the value it had is sent too: should another window have changed it, that must be said
      const same = value === was;
      const send = (to: Value, from: Value, undo: boolean) => {
        if (!same) show(note, prop.id, to);
        const after = (queue.get(key) ?? Promise.resolve())
          .catch(() => undefined)
          .then(() => {
            // Undo of a choice says what it was, should a lock have taken it out meanwhile
            const o = undo && prop.type === "choice" ? prop.options.find((x) => x.id === to) : undefined;
            return propsApi.set(note, prop.id, to, from, undo, o && { name: o.name, color: o.color });
          })
          .catch((e: unknown) => {
            if (!same) show(note, prop.id, from);
            throw e;
          })
          .finally(() => {
            void qc.invalidateQueries({ queryKey: ["note-props", note] });
            void qc.invalidateQueries({ queryKey: ["notes", "table"] });
            void qc.invalidateQueries({ queryKey: PROPS_KEY });
          });
        queue.set(key, after);
        return after;
      };
      const said = `${prop.name}: ${valueText(prop, value, people) || "empty"}`;
      send(value, was, false).then(
        () => same || toast.success(said, { id: key, action: { label: "Undo", onClick: () => tryUndo(() => send(was, value, true), prop.name) } }),
        (e: unknown) => {
          if (typedType(prop) && value !== null && !same) unsaved.set(key, String(value));
          if (e instanceof ApiError && e.status === 409) toast.error(`“${prop.name}” was changed elsewhere. Nothing was saved; it shows what is stored now.`, { id: key });
          else toast.error(`${prop.name} was not saved: ${errorText(e)}`, { id: key });
        },
      );
    },
    [qc, show],
  );
}

interface EditorProps {
  note: string;
  prop: Property;
  value: Value;
  people: Person[];
  /** What the editor hangs from; the focus goes back to it. */
  anchor: HTMLElement;
  /** ``was``: the value when the editor opened, which is what this replaces. */
  onCommit: (value: Value, was: Value) => void;
  onClose: () => void;
}

type FieldProps = Omit<EditorProps, "onCommit"> & { was: Value; onCommit: (value: Value) => void };

/** Change one value: a list to pick from for a choice, a person or yes/no, else a field. */
export function ValueEditor(p: EditorProps) {
  const { prop } = p;
  // a change made since it opened, in another window, must be a conflict and not be written over
  const was = useRef(p.value).current;
  const field = { ...p, was, onCommit: (v: Value) => p.onCommit(v, was) };
  return (
    <Pop anchor={p.anchor} label={prop.name} onClose={p.onClose}>
      {typedType(prop) ? <TypeValue {...field} /> : <PickValue {...field} />}
    </Pop>
  );
}

function PickValue({ prop, value, people, anchor, onCommit, onClose }: FieldProps) {
  const qc = useQueryClient();
  const [typed, setTyped] = useState("");
  const done = (v: Value) => {
    anchor.focus({ preventScroll: true });
    onCommit(v);
    onClose();
  };
  const all: { value: Value; label: string; color?: string }[] =
    prop.type === "choice"
      ? prop.options.filter((o) => !o.gone).map((o) => ({ value: o.id, label: o.name, color: o.color }))
      : prop.type === "person"
        ? people.map((x) => ({ value: x.id, label: x.name }))
        : [
            { value: true, label: "Yes" },
            { value: false, label: "No" },
          ];
  const word = typed.trim();
  const found = all.filter((o) => o.label.toLocaleLowerCase().includes(word.toLocaleLowerCase()));
  const fresh = !!word && prop.type !== "yesno" && !all.some((o) => o.label.toLocaleLowerCase() === word.toLocaleLowerCase());
  const add = async () => {
    try {
      if (prop.type === "person") {
        const made = await api.addPerson(word);
        await qc.invalidateQueries({ queryKey: ["people"] });
        done(made.id);
      } else {
        const color = COLORS[prop.options.length % COLORS.length]!.id;
        const changed = await propsApi.addOption(prop.id, word, color);
        qc.setQueryData<Property[]>(PROPS_KEY, (old) => old?.map((x) => (x.id === changed.id ? changed : x)));
        done(changed.options.find((o) => o.name === word && !o.gone)?.id ?? null);
      }
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  return (
    <>
      {prop.type !== "yesno" && (
        <input
          className="input np-find"
          aria-label={prop.type === "person" ? "Find or add a person" : "Find or add a choice"}
          placeholder="Find or add…"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            if (found[0]) done(found[0].value);
            else if (fresh) void add();
          }}
        />
      )}
      <div className="np-list" role="listbox" aria-label={prop.name}>
        {found.map((o) => (
          <button key={String(o.value)} type="button" role="option" aria-selected={o.value === value} onClick={() => done(o.value)}>
            {o.color ? (
              <span className="np-chip" style={colorStyle(o.color)}>
                {o.label}
              </span>
            ) : (
              <span>{o.label}</span>
            )}
            {o.value === value && <Check />}
          </button>
        ))}
        {fresh && (
          <button type="button" onClick={() => void add()}>
            <Plus /> Add “{word}”
          </button>
        )}
        {value !== null && !word && (
          <button type="button" className="np-quiet" onClick={() => done(null)}>
            No value
          </button>
        )}
      </div>
    </>
  );
}

function TypeValue({ note, prop, was, anchor, onCommit, onClose }: FieldProps) {
  const key = `${note}/${prop.id}`;
  const draft = useRef(unsaved.get(key)).current;
  const start = draft ?? (was === null ? "" : String(was));
  const [text, setText] = useState(start);
  const [problem, setProblem] = useState("");
  const box = useRef<HTMLFormElement>(null);
  const settled = useRef(false);
  const latest = useRef(text);
  latest.current = text;
  /** False: it cannot be read, and nothing is done with it. */
  const commit = useCallback(
    (raw: string) => {
      if (settled.current) return true;
      const t = raw.trim();
      const next: Value = !t ? null : prop.type === "number" ? parseNumber(t) : t;
      if (t && next === null) {
        unsaved.set(key, raw);
        setProblem("That can be read more than one way, or is no number. Write it like 1000 or 1.5.");
        return false;
      }
      settled.current = true;
      unsaved.delete(key);
      onCommit(next);
      return true;
    },
    [key, prop.type, onCommit],
  );
  const finish = (v: string) => {
    if (!commit(v)) return;
    anchor.focus({ preventScroll: true });
    onClose();
  };
  // closed by a click elsewhere: what was typed is kept (a date only once it is a whole one)
  useEffect(() => {
    settled.current = false;
    const input = box.current!.querySelector("input")!;
    return () => {
      const t = latest.current;
      // an empty date field was cleared, unless the browser holds a half typed date in it
      const half = prop.type === "date" && (t ? !isPlausibleDate(t) : input.validity.badInput);
      if (t === start || half) return;
      if (!commit(t)) toast.error(`${prop.name} was not saved: “${t}” is not a clear number. Open it again to correct it.`);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => void box.current?.querySelector("input")?.select(), []);
  return (
    <form
      ref={box}
      className="np-type"
      onSubmit={(e) => {
        e.preventDefault();
        finish(text);
      }}
      // the date field saves by itself; this keeps what it has so far, should the panel close first
      onChange={(e) => prop.type === "date" && setText((e.target as HTMLInputElement).value)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          settled.current = true; // given up
          unsaved.delete(key);
        } else if (e.key === "Enter" && prop.type === "date" && draft !== undefined) {
          e.preventDefault();
          finish(latest.current);
        }
      }}
    >
      {prop.type === "date" ? (
        <DateField value={start || null} label={prop.name} onCommit={(v) => finish(v ?? "")} />
      ) : (
        <input
          className="input"
          aria-label={prop.name}
          aria-invalid={!!problem}
          inputMode={prop.type === "number" ? "decimal" : undefined}
          value={text}
          maxLength={500}
          onChange={(e) => (setText(e.target.value), setProblem(""))}
        />
      )}
      {was !== null && (
        <button type="button" className={cx("btn sm ghost")} onClick={() => finish("")}>
          Clear
        </button>
      )}
      {(problem || draft !== undefined) && (
        <small className="np-problem" role="alert">
          {problem || "Not saved yet. Press Enter to try again."}
        </small>
      )}
    </form>
  );
}
