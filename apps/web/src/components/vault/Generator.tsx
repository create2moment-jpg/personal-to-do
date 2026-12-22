import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "../../lib/errors";
import { type Generated, type GeneratorChoice, vault } from "../../lib/vault";
import { Segmented } from "../settings/controls";

const GROUPS = [
  ["lower", "a–z"],
  ["upper", "A–Z"],
  ["digits", "0–9"],
  ["symbols", "!#%"],
] as const;
const SEPARATORS = [
  ["-", "Hyphen"],
  [" ", "Space"],
  [".", "Dot"],
  ["_", "Underscore"],
] as const;

/** The last choice, as long as the page is open. The values themselves are not kept. */
let last: GeneratorChoice = { kind: "password", words: 5, separator: "-", length: 20, groups: ["lower", "upper", "digits", "symbols"], avoid_look_alikes: false };

export function Generator({ onUse, onClose }: { onUse: (value: string) => void; onClose: () => void }) {
  const [choice, setChoice] = useState(last);
  const [made, setMade] = useState<Generated | null>(null);
  const [error, setError] = useState("");
  const asked = useRef(0);
  const make = useCallback((c: GeneratorChoice) => {
    const mine = ++asked.current;
    vault.generate(c).then(
      (g) => {
        if (mine !== asked.current) return;
        setMade(g);
        setError("");
      },
      (e: unknown) => mine === asked.current && setError(errorText(e)),
    );
  }, []);
  useEffect(() => {
    vault.hide(); // one value on the screen
    const t = window.setTimeout(() => make(choice), 80); // the slider moves through many lengths
    return () => window.clearTimeout(t);
  }, [choice, make]);
  const set = (part: Partial<GeneratorChoice>) => {
    last = { ...choice, ...part };
    setChoice(last);
  };
  const isWords = choice.kind === "words";
  return (
    <div className="vt-block vt-generator" role="group" aria-label="Generator">
      <output className="vt-made vt-mono" aria-label="Generated" translate="no">
        {made?.value ?? "…"}
      </output>
      {error ? (
        <p className="vt-error" role="alert">
          {error}
        </p>
      ) : (
        <p className="vt-help">{made ? `Drawn at random: ${Math.round(made.bits)} bits.${made.bits < 60 ? " Short: fine for a door code, not for an account." : ""}` : " "}</p>
      )}
      <Segmented
        label="Kind"
        value={choice.kind}
        options={[
          ["password", "Characters"],
          ["words", "Words"],
        ]}
        onChange={(kind) => set({ kind })}
      />
      {isWords ? (
        <>
          <label className="vt-range">
            <span>
              Words <b>{choice.words}</b>
            </span>
            <input type="range" min={4} max={12} value={choice.words} onChange={(e) => set({ words: Number(e.target.value) })} />
          </label>
          <label className="vt-range">
            <span>Between them</span>
            <select className="select" value={choice.separator} onChange={(e) => set({ separator: e.target.value })}>
              {SEPARATORS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : (
        <>
          <label className="vt-range">
            <span>
              Length <b>{choice.length}</b>
            </span>
            <input type="range" min={8} max={64} value={choice.length} onChange={(e) => set({ length: Number(e.target.value) })} />
          </label>
          <div className="vt-checks">
            {GROUPS.map(([g, l]) => {
              const on = choice.groups.includes(g);
              return (
                <label key={g} className="vt-mini">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={on && choice.groups.length === 1}
                    onChange={() => set({ groups: GROUPS.map(([x]) => x).filter((x) => (x === g ? !on : choice.groups.includes(x))) })}
                  />{" "}
                  {l}
                </label>
              );
            })}
            <label className="vt-mini">
              <input type="checkbox" checked={choice.avoid_look_alikes} onChange={(e) => set({ avoid_look_alikes: e.target.checked })} /> No 0 O 1 l I
            </label>
          </div>
        </>
      )}
      <div className="vt-actions">
        <button type="button" className="btn primary sm" disabled={!made} onClick={() => made && onUse(made.value)}>
          Use this
        </button>
        <button type="button" className="btn sm" onClick={() => make(choice)}>
          <RefreshCw /> Another
        </button>
        <button type="button" className="btn sm ghost" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
