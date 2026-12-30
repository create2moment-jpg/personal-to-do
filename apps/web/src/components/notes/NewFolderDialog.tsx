import { useQueryClient } from "@tanstack/react-query";
import { Folder, FolderPlus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { errorText } from "../../lib/errors";
import { areaRows, homeName, HOMES_KEY, type Homes, homesApi } from "../../lib/noteHomes";
import { DEEPEST, levelsLeft, planFolders, splitLevels } from "../../lib/noteTree";
import { tryUndo } from "../../lib/tryUndo";
import { cx } from "../../lib/util";
import { Dialog } from "../primitives";
import { removeNewFolders } from "./folders";
import { refreshHomes } from "./moves";

type Made = { id: string; name: string };

interface Props {
  /** What to make the folder in (null: at the top); no dialog when null itself. */
  ask: { parent: string | null } | null;
  homes: Homes | undefined;
  onClose: () => void;
  /** Show the folder, with a new note in it if asked for. False: the note could not be made. */
  onOpen: (id: string, startNote: boolean) => Promise<boolean>;
  /** Undo took these away again. */
  onRemoved: (ids: string[], parent: string | null) => void;
}

/** "New folder", several levels at once. Levels that are there already are used. */
export function NewFolderDialog({ ask, homes, ...more }: Props) {
  const parent = ask ? homes?.areas.find((a) => a.id === ask.parent) : undefined;
  const title = parent ? `New folder in “${parent.name}”` : "New folder";
  // what was made by a try that failed half way: closing says so, and Undo can still take it away
  const made = useRef<Made[]>([]);
  const close = () => {
    if (made.current.length && ask) say(made.current, `Made “${made.current.map((m) => m.name).join(" › ")}” only`, ask.parent, more.onRemoved);
    made.current = [];
    more.onClose();
  };
  return (
    <Dialog open={!!ask} onClose={close} label={title} width={460}>
      {ask && <Body title={title} parent={ask.parent} homes={homes} made={made} {...more} onClose={close} />}
    </Dialog>
  );
}

function say(made: Made[], title: string, parent: string | null, onRemoved: Props["onRemoved"]) {
  toast.success(title, { duration: 12_000, action: { label: "Undo", onClick: () => tryUndo(() => removeNewFolders(made).then((ids) => onRemoved(ids, parent))) } });
}

function Body({ title, parent, homes, made, onClose, onOpen, onRemoved }: Omit<Props, "ask"> & { title: string; parent: string | null; made: { current: Made[] } }) {
  const qc = useQueryClient();
  const [names, setNames] = useState([""]);
  const [startNote, setStartNote] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const [focus, setFocus] = useState<{ level: number } | null>({ level: 0 });
  useEffect(() => {
    if (focus) inputs.current[focus.level]?.focus();
  }, [focus]);

  const areas = homes?.areas ?? [];
  const room = levelsLeft(areas, parent);
  const plan = planFolders(areas, parent, names);
  const above = [homeName(homes, "area"), ...(areaRows(areas).find((r) => r.id === parent)?.path ?? [])];
  const tooDeep = names.length > room;

  const type = (i: number, value: string) => {
    setError(null);
    const parts = splitLevels(value.replace(/^\s+/, ""));
    if (parts.length === 1) return setNames(names.map((n, j) => (j === i ? parts[0]! : n)));
    const kept = parts.filter((p, j) => p || j === parts.length - 1); // the last, empty one is where typing goes on
    setNames([...names.slice(0, i), ...kept, ...names.slice(i + 1)]);
    setFocus({ level: i + kept.length - 1 });
  };
  const add = () => {
    setNames([...names, ""]);
    setFocus({ level: names.length });
  };
  const remove = (i: number) => {
    setNames(names.filter((_, j) => j !== i));
    setFocus({ level: i - 1 });
  };

  const submit = async () => {
    if (busy || !homes) return;
    if (!plan.length) return setError("Type a name first.");
    if (plan.length > room) return setError(`Too deep: only ${room} ${room === 1 ? "level fits" : "levels fit"} here.`);
    if (plan.some((l) => l.name.length > 80)) return setError("Use at most 80 characters for a name.");
    setBusy(true);
    let at = parent;
    let done = 0;
    try {
      for (const level of plan) {
        if (level.there) at = level.there.id;
        else {
          const a = await homesApi.addArea(level.name, at);
          made.current.push({ id: a.id, name: a.name });
          at = a.id;
        }
        done += 1;
      }
    } catch (e) {
      await qc.refetchQueries({ queryKey: HOMES_KEY }); // what was made now counts as there
      const list = (l: string[]) => `“${l.join("”, “")}”`;
      const were = made.current.map((m) => m.name);
      setError(`${were.length ? `Made: ${list(were)}.` : "Nothing was made."} Not made: ${list(plan.slice(done).map((l) => l.name))}. ${errorText(e)}`);
      setBusy(false);
      return;
    }
    await qc.refetchQueries({ queryKey: HOMES_KEY }); // known before it is shown
    refreshHomes(qc);
    const fresh = made.current;
    made.current = [];
    onClose();
    const path = plan.map((l) => l.name).join(" › ");
    if (fresh.length) say(fresh, `Created “${path}”`, parent, onRemoved);
    else toast(`“${path}” is there already`);
    if (at && !(await onOpen(at, startNote))) toast.error(`“${path}” is there, but the note could not be made.`);
  };

  return (
    <form
      className="wg-dialog new-folder"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3>{title}</h3>
      <div className="new-folder-levels">
        {names.map((n, i) => (
          <div key={i} className="new-folder-level" style={{ marginLeft: `${i * 1.1429}rem` }}>
            <Folder aria-hidden />
            <input
              ref={(el) => void (inputs.current[i] = el)}
              className={cx("input", (i >= room || (!!error && i === 0 && !plan.length)) && "invalid")}
              aria-label={i ? `Folder inside, level ${i + 1}` : "Name"}
              placeholder={i ? "Folder inside" : "Name, for example Work"}
              value={n}
              onChange={(e) => type(i, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Backspace" && i && !n) (e.preventDefault(), remove(i));
              }}
            />
            {i > 0 && (
              <button type="button" className="btn icon sm ghost" aria-label={`Remove level ${i + 1}`} onClick={() => remove(i)}>
                <X />
              </button>
            )}
          </div>
        ))}
        <button type="button" className="btn sm ghost new-folder-add" style={{ marginLeft: `${names.length * 1.1429}rem` }} disabled={names.length >= room} title={names.length >= room ? DEEPEST : undefined} onClick={add}>
          <FolderPlus /> Add a folder inside
        </button>
        <p className="faint new-folder-tip">{names.length >= room ? `${DEEPEST}.` : "Or type several at once: Work / Release / Checks"}</p>
      </div>
      {plan.length > 0 && (
        <div className="new-folder-preview" role="group" aria-label="Preview">
          <div className="faint">In {above.join(" › ")}</div>
          <ul>
            {plan.map((l, i) => (
              <li key={i} style={{ paddingLeft: `${i * 1.1429}rem` }} className={cx(!!l.there && "there", i >= room && "over")}>
                <Folder aria-hidden />
                <span>{l.name}</span>
                <small>{i >= room ? "too deep" : l.there ? "already there, used" : "new"}</small>
              </li>
            ))}
          </ul>
        </div>
      )}
      <label className="view-check">
        <input type="checkbox" checked={startNote} onChange={(e) => setStartNote(e.target.checked)} />
        <span>Start a note in it</span>
      </label>
      {(error || tooDeep) && (
        <div className="wg-error" role="alert">
          {error ?? `Too deep: only ${room} ${room === 1 ? "level fits" : "levels fit"} here.`}
        </div>
      )}
      <div className="wg-dialog-foot">
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={busy || tooDeep}>
          Create
        </button>
      </div>
    </form>
  );
}
