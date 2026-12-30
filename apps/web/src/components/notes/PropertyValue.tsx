import { useQueryClient } from "@tanstack/react-query";
import { Check, Plus } from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "../../lib/api";
import type { NoteValuesOut } from "../../lib/api.gen";
import { errorText } from "../../lib/errors";
import { PROPS_KEY, propsApi, type Person, type Property, type Row, type Value, valueText } from "../../lib/noteProps";
import { COLORS } from "../../lib/textFormat";
import { tryUndo } from "../../lib/tryUndo";
import { cx } from "../../lib/util";
import { DateField } from "../DateField";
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
      const send = (to: Value, from: Value, undo: boolean) => {
        show(note, prop.id, to);
        const after = (queue.get(key) ?? Promise.resolve())
          .catch(() => undefined)
          .then(() => propsApi.set(note, prop.id, to, from, undo))
          .catch((e: unknown) => {
            show(note, prop.id, from);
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
      if (value === was) return;
      const said = `${prop.name}: ${valueText(prop, value, people) || "empty"}`;
      send(value, was, false).then(
        () => toast.success(said, { id: key, action: { label: "Undo", onClick: () => tryUndo(() => send(was, value, true), prop.name) } }),
        (e: unknown) =>
          e instanceof ApiError && e.status === 409
            ? toast.error(`“${prop.name}” was changed elsewhere. Nothing was saved; it shows what is stored now.`, { id: key })
            : toast.error(`${prop.name} was not saved: ${errorText(e)}`, { id: key }),
      );
    },
    [qc, show],
  );
}

interface EditorProps {
  prop: Property;
  value: Value;
  people: Person[];
  /** What the editor hangs from; the focus goes back to it. */
  anchor: HTMLElement;
  onCommit: (value: Value) => void;
  onClose: () => void;
}

/** Change one value: a list to pick from for a choice, a person or yes/no, else a field. */
export function ValueEditor(p: EditorProps) {
  const { prop } = p;
  return (
    <Pop anchor={p.anchor} label={prop.name} onClose={p.onClose}>
      {prop.type === "choice" || prop.type === "person" || prop.type === "yesno" ? <PickValue {...p} /> : <TypeValue {...p} />}
    </Pop>
  );
}

function PickValue({ prop, value, people, anchor, onCommit, onClose }: EditorProps) {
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

function TypeValue({ prop, value, anchor, onCommit, onClose }: EditorProps) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const box = useRef<HTMLFormElement>(null);
  const settled = useRef(false);
  const latest = useRef(text);
  latest.current = text;
  const commit = useCallback(
    (raw: string) => {
      if (settled.current) return;
      const t = raw.trim();
      const next: Value = !t ? null : prop.type === "number" ? Number(t.replace(",", ".")) : t;
      if (typeof next === "number" && !Number.isFinite(next)) return void toast.error("That is not a number");
      settled.current = true;
      onCommit(next);
    },
    [prop.type, onCommit],
  );
  const finish = (v: string) => {
    commit(v);
    anchor.focus({ preventScroll: true });
    onClose();
  };
  // closed by a click elsewhere: what was typed is kept
  useEffect(() => {
    settled.current = false;
    return () => {
      if (prop.type !== "date" && latest.current !== (value === null ? "" : String(value))) commit(latest.current);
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
      onKeyDown={(e) => {
        if (e.key === "Escape") settled.current = true; // given up
      }}
    >
      {prop.type === "date" ? (
        <DateField value={value === null ? null : String(value)} label={prop.name} onCommit={(v) => finish(v ?? "")} />
      ) : (
        <input className="input" aria-label={prop.name} inputMode={prop.type === "number" ? "decimal" : undefined} value={text} maxLength={500} onChange={(e) => setText(e.target.value)} />
      )}
      {value !== null && (
        <button type="button" className={cx("btn sm ghost")} onClick={() => finish("")}>
          Clear
        </button>
      )}
    </form>
  );
}
