/**
 * Settings → Shortcuts (B-159): every action with its key, in groups, with a search. Click a key, press the new one. A
 * clash is said at once and names the other action; nothing is saved until the owner has chosen.
 */
import { useQueryClient } from "@tanstack/react-query";
import { RotateCcw, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ACTION, ACTIONS, type Action, FIXED_ROWS } from "../lib/actions";
import { api } from "../lib/api";
import { errorText } from "../lib/errors";
import { isPlain, keyText, refused, stepsOf } from "../lib/keys";
import { bindingOf, changeTo, type Clash, clashesOf, isChanged, keyLabel, type LayoutKey, setOverrides, setRecording, useKeymap } from "../lib/keymap";
import { comboLabel, shortcutsOf } from "../lib/layoutKeys";
import { allLayouts, useLayoutStore } from "../lib/layoutStore";
import { IS_APPLE } from "../lib/platform";
import { shortcutRowId, slug } from "../lib/shortcuts";
import { cx } from "../lib/util";
import { Group } from "./settings/controls";
import { Keys } from "./primitives";

/** A second key of a two-step shortcut is waited for this long. */
const SECOND_MS = 1200;

interface Problem {
  id: string;
  binding: string;
  clashes: Clash[];
}

const text = (binding: string) => keyText(binding, IS_APPLE);

export function ShortcutSettings() {
  useKeymap();
  const qc = useQueryClient();
  const store = useLayoutStore();
  const layoutCombos = shortcutsOf(allLayouts(store.doc), store.doc.quick);
  const layouts: LayoutKey[] = allLayouts(store.doc).flatMap((l) => (layoutCombos.has(l.id) ? [{ name: l.name, combo: layoutCombos.get(l.id)! }] : []));
  const [query, setQuery] = useState("");
  const [recording, setRecordingId] = useState<string | null>(null);
  const [first, setFirst] = useState("");
  const [why, setWhy] = useState("");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [said, setSaid] = useState("");

  const save = async (patch: Parameters<typeof api.updateSettings>[0], message: string) => {
    try {
      const saved = await api.updateSettings(patch);
      setOverrides(saved.shortcuts);
      qc.setQueryData(["settings"], saved);
      setSaid(message);
      return true;
    } catch (e) {
      toast.error("The shortcut was not saved", { description: errorText(e) });
      return false;
    }
  };

  /** Give `id` this key, or say what is in the way. */
  const apply = (id: string, binding: string) => {
    const a = ACTION.get(id)!;
    // the default brings its spare keys with it: all of them must be free
    const keys = binding === a.keys[0] ? a.keys : [binding];
    const found = keys.flatMap((k) => clashesOf(id, k, layouts));
    const clashes = found.filter((c, i) => found.findIndex((d) => d.id === c.id) === i);
    setRecordingId(null);
    if (clashes.length) return setProblem({ id, binding, clashes });
    setProblem(null);
    void save({ shortcut_changes: changeTo(id, binding) }, binding ? `${a.label}: ${text(binding)}` : `${a.label}: no key`);
  };

  /** The other action gets this one's old key, when that leaves both free. */
  const swapWith = (p: Problem): Action | null => {
    const old = bindingOf(p.id);
    const [clash, more] = p.clashes;
    if (!old || more || clash?.kind !== "action") return null;
    const other = ACTION.get(clash.id)!;
    const free = clashesOf(other.id, old, layouts).every((c) => c.id === p.id) && !old.startsWith(`${p.binding} `) && !p.binding.startsWith(`${old} `) && old !== p.binding;
    return free ? other : null;
  };

  const resolve = (p: Problem, swap: boolean) => {
    const old = bindingOf(p.id);
    const changes = Object.assign({}, changeTo(p.id, p.binding), ...p.clashes.map((c) => changeTo(c.id, swap ? old : "")));
    setProblem(null);
    void save({ shortcut_changes: changes }, `${ACTION.get(p.id)!.label}: ${text(p.binding)}`);
  };

  const start = (id: string) => {
    setProblem(null);
    setFirst("");
    setWhy("");
    setRecordingId(id);
  };

  // while a key is being recorded every key is for the recorder, and none of them does anything else
  const applyNow = useRef(apply);
  applyNow.current = apply;
  const firstNow = useRef(first);
  firstNow.current = first;
  useEffect(() => {
    if (!recording) return;
    setRecording(true);
    let wait: ReturnType<typeof setTimeout> | undefined;
    const finish = (binding: string) => {
      clearTimeout(wait);
      applyNow.current(recording, binding);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab") return setRecordingId(null); // the focus moves on, as everywhere
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat || e.isComposing) return;
      const bare = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
      if (e.key === "Escape" && bare) return setRecordingId(null);
      if ((e.key === "Backspace" || e.key === "Delete") && bare) return finish("");
      const step = stepsOf(e)[0];
      if (!step) return;
      if (e.metaKey && !IS_APPLE) return setWhy("The Super key belongs to the desktop.");
      const binding = firstNow.current ? `${firstNow.current} ${step}` : step;
      const own = ACTION.get(recording)!.keys.includes(binding);
      const no = own ? null : refused(binding);
      if (no) return setWhy(`${text(step)}: ${no}.`);
      setWhy("");
      // a typed key can be the first of two
      if (!firstNow.current && isPlain(step)) {
        firstNow.current = step;
        setFirst(step);
        wait = setTimeout(() => finish(step), SECOND_MS);
      } else finish(binding);
    };
    const away = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.(`[data-record="${recording}"]`)) setRecordingId(null);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", away, true);
    return () => {
      clearTimeout(wait);
      setRecording(false);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", away, true);
    };
  }, [recording]);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (label: string, keys: string, group: string) => words.every((w) => `${label} ${keys} ${group}`.toLowerCase().includes(w));
  const groups = [...new Set(ACTIONS.map((a) => a.group))]
    .map((group) => ({ group, actions: ACTIONS.filter((a) => a.group === group && found(a.label, keyLabel(a.id), group)) }))
    .filter((g) => g.actions.length);
  const fixed = FIXED_ROWS.filter(([label, combo]) => found(label, combo, "fixed"));
  const layoutRows = layouts.map((l): [string, string] => [`Layout: ${l.name}`, comboLabel(l.combo, IS_APPLE)]).filter(([l, k]) => found(l, k, "layouts"));
  const changed = ACTIONS.some((a) => isChanged(a.id));

  const resetAll = async () => {
    const before = (qc.getQueryData(["settings"]) as { shortcuts?: Record<string, string> } | undefined)?.shortcuts ?? {};
    setProblem(null);
    if (await save({ shortcuts: {} }, "All shortcuts are back to their defaults")) {
      toast.success("All shortcuts are back to their defaults", { action: { label: "Undo", onClick: () => void save({ shortcuts: before }, "Your shortcuts are back") } });
    }
  };

  const row = (a: Action) => {
    const combo = keyLabel(a.id);
    const on = recording === a.id;
    const clash = problem?.id === a.id ? problem : null;
    const other = clash && swapWith(clash);
    return (
      <div key={a.id} className="sx-row compact-row kbd-row" data-row-id={shortcutRowId(a.label)} data-action={a.id}>
        <div className="sx-text">
          <div className="sx-label">{a.label}</div>
          {isChanged(a.id) && <div className="sx-help">Default: {a.keys[0] ? text(a.keys[0]) : "no key"}</div>}
        </div>
        <div className="sx-control kbd-control">
          {isChanged(a.id) && (
            <button type="button" className="btn icon ghost" aria-label={`Back to the default for ${a.label}`} title="Back to the default" onClick={() => apply(a.id, a.keys[0] ?? "")}>
              <RotateCcw />
            </button>
          )}
          <button type="button" className={cx("sx-btn kbd-key", on && "on")} data-record={a.id} aria-label={on ? `Press the new keys for ${a.label}. Escape cancels, Delete removes the key.` : `Change the key for ${a.label}: ${combo || "no key"}`} onClick={() => start(a.id)}>
            {on ? (first ? `${text(first)}, then…` : "Press keys…") : combo ? <Keys combo={combo} /> : <span className="faint">Add key</span>}
          </button>
        </div>
        {on && (
          <div className="kbd-note" role="status">
            {why || "One key, or two one after the other. Esc cancels, Delete removes the key."}
          </div>
        )}
        {clash && (
          <div className="kbd-note kbd-clash" role="alert">
            <span>
              {text(clash.binding || a.keys[0]!)} is used by {clash.clashes.map((c) => `“${c.label}”`).join(" and ")}
              {clash.clashes.some((c) => c.kind === "fixed") ? ", which is fixed." : clash.clashes.some((c) => c.kind === "layout") ? ". Change that one under Layouts, or choose again." : "."}
            </span>
            <span className="kbd-choices">
              {other && (
                <button type="button" className="sx-btn" onClick={() => resolve(clash, true)}>
                  Swap: “{other.label}” gets {keyLabel(a.id)}
                </button>
              )}
              {clash.clashes.every((c) => c.kind === "action") && (
                <button type="button" className="sx-btn" onClick={() => resolve(clash, false)}>
                  Take it: the other has no key
                </button>
              )}
              <button type="button" className="sx-btn" onClick={() => start(a.id)}>
                Choose again
              </button>
              <button type="button" className="sx-btn" onClick={() => setProblem(null)}>
                Cancel
              </button>
            </span>
          </div>
        )}
      </div>
    );
  };

  const plain = (title: string, rows: [string, string][], footer: string) =>
    rows.length > 0 && (
      <Group title={title} id={`kbd-group-${slug(title)}`} footer={footer}>
        {rows.map(([label, combo]) => (
          <div key={label} className="sx-row compact-row" data-row-id={shortcutRowId(label)}>
            <div className="sx-label">{label}</div>
            <div className="sx-control">
              <span className="sx-kbd-row">
                <Keys combo={combo} />
              </span>
            </div>
          </div>
        ))}
      </Group>
    );

  return (
    <>
      <div className="kbd-top">
        <div className="sx-search">
          <Search className="mag" aria-hidden />
          <input type="search" aria-label="Search shortcuts" placeholder="Search actions or keys" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <button type="button" className="sx-btn" disabled={!changed} onClick={() => void resetAll()}>
          Reset all shortcuts
        </button>
      </div>
      <span className="sr-only" role="status">
        {said}
      </span>
      {groups.map((g) => (
        <Group key={g.group} title={g.group} id={`kbd-group-${slug(g.group)}`}>
          {g.actions.map(row)}
        </Group>
      ))}
      {plain("Layouts", layoutRows, "Changed in Settings, Layouts.")}
      {plain("Fixed", fixed, "These keys stay as they are.")}
      {!groups.length && !layoutRows.length && !fixed.length && <p className="muted">No action matches “{query}”.</p>}
    </>
  );
}
