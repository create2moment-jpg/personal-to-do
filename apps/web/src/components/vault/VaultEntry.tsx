import { keyLabel } from "../../lib/keymap";
import { Copy, ExternalLink, Eye, EyeOff, Globe, KeyRound, LifeBuoy, Loader2, type LucideIcon, NotebookText, Pencil, Plus, Printer, Trash2, WandSparkles, X } from "lucide-react";
import { tryUndo } from "../../lib/tryUndo";
import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { errorText } from "../../lib/errors";
import { relativeTime, cx } from "../../lib/util";
import { type Draft, type EntryDetail, type EntryField, type EntryKind, type EntrySummary, isDirty, safeUrl, useVault, vault, VaultLocked } from "../../lib/vault";
import { EmptyState, Keys } from "../primitives";
import { Generator } from "./Generator";
import { RecoverySheet } from "./RecoverySheet";
import { VaultHistory } from "./VaultHistory";
import { PlainArea, PlainInput, SecretInput } from "./fields";

export const KINDS: Record<EntryKind, { label: string; icon: LucideIcon; secret: string }> = {
  login: { label: "Login", icon: Globe, secret: "Password" },
  key: { label: "Key", icon: KeyRound, secret: "Key" },
  note: { label: "Note", icon: NotebookText, secret: "Secret" },
};

/** A toast never holds a title or a value: it stays on the screen after a lock. A lock shows itself. */
export const failed = (e: unknown) => {
  if (!(e instanceof VaultLocked)) toast.error(errorText(e));
};

export const copySecret = (e: EntrySummary) => {
  if (!e.has_secret) return void toast("This entry has no password or key.");
  void vault.copy(e.id, "secret", KINDS[e.kind].secret).catch(failed);
};
export const copyUser = (e: EntrySummary) => {
  if (!e.username) return void toast("This entry has no user name.");
  void vault
    .copyPlain(e.username)
    .then(() => toast("User name copied"))
    .catch(failed);
};

/** Opens only here, on a click: http and https, a new tab, no referrer and no link back to this page. */
function openAddress(href: string) {
  const a = document.createElement("a");
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.referrerPolicy = "no-referrer";
  a.click();
}

function Row({ label, children, actions, stacked }: { label: string; children: ReactNode; actions?: ReactNode; stacked?: boolean }) {
  return (
    <div className={cx("vt-row", stacked && "stacked")} role="group" aria-label={label}>
      <div className="vt-row-label">{label}</div>
      <div className="vt-row-value">{children}</div>
      <div className="vt-row-actions">{actions}</div>
    </div>
  );
}

/** One value that is hidden until asked for. Showing it hides the one shown before. */
function HiddenRow({ id, what, label, stacked }: { id: string; what: string; label: string; stacked?: boolean }) {
  const { shown } = useVault();
  const value = shown?.id === id && shown.what === what && shown.revision === undefined ? shown.value : null;
  const low = label.toLowerCase();
  return (
    <Row
      label={label}
      stacked={stacked}
      actions={
        <>
          <button
            type="button"
            className="btn icon ghost"
            aria-label={value === null ? `Show ${low}` : `Hide ${low}`}
            title={value === null ? "Show" : "Hide"}
            aria-pressed={value !== null}
            onClick={() => (value === null ? void vault.show(id, what).catch(failed) : vault.hide())}
          >
            {value === null ? <Eye /> : <EyeOff />}
          </button>
          <button type="button" className="btn icon ghost" aria-label={`Copy ${low}`} title="Copy without showing" onClick={() => void vault.copy(id, what, label).catch(failed)}>
            <Copy />
          </button>
        </>
      }
    >
      {value === null ? (
        <span className="vt-dots" aria-label="Hidden">
          ••••••••••••
        </span>
      ) : (
        <span className={cx("vt-shown", what !== "notes" && "vt-mono")} data-testid="vault-shown" translate="no">
          {value}
        </span>
      )}
    </Row>
  );
}

function PlainRow({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  const copy = () =>
    void vault
      .copyPlain(value)
      .then(() => toast("Copied"))
      .catch(failed);
  return (
    <Row
      label={label}
      actions={
        <>
          {children}
          <button type="button" className="btn icon ghost" aria-label={`Copy ${label.toLowerCase()}`} title="Copy" onClick={copy}>
            <Copy />
          </button>
        </>
      }
    >
      <span className="vt-text" translate="no">
        {value}
      </span>
    </Row>
  );
}

export function VaultEntry({ onWayBack }: { onWayBack: () => void }) {
  const { entries, selected, detail, drafts } = useVault();
  if (!selected) {
    if (!entries) return null;
    return entries?.length ? (
      <EmptyState icon={KeyRound} title="Choose an entry">
        Type to search, use the arrows, and press Enter.
      </EmptyState>
    ) : (
      <EmptyVault onWayBack={onWayBack} />
    );
  }
  const draft = drafts[selected];
  if (draft?.state === "conflict") return <Conflict draft={draft} />;
  if (draft) return <EntryForm key={draft.id} draft={draft} />;
  const entry = entries?.find((e) => e.id === selected);
  if (!entry) return null;
  return <EntryView entry={entry} fields={detail?.id === entry.id ? detail.fields : null} detail={detail?.id === entry.id ? detail : null} />;
}

function EmptyVault({ onWayBack }: { onWayBack: () => void }) {
  const { status } = useVault();
  const [sheet, setSheet] = useState(false);
  return (
    <div className="vt-empty">
      <EmptyState icon={KeyRound} title="Your vault is empty">
        Add a login, a key or a private note with “New”. Before that, put the passphrase on paper.
      </EmptyState>
      <button type="button" className="btn primary" onClick={() => setSheet(true)}>
        <Printer /> Print the recovery sheet
      </button>
      {status && !status.recovery && (
        <div className="vt-offer">
          <p>If you wish, set up a way back in now, for the day the passphrase is forgotten: a code in your own mailbox and three questions of your own.</p>
          <button type="button" className="btn" onClick={onWayBack}>
            <LifeBuoy /> Set up a way back in
          </button>
        </div>
      )}
      <RecoverySheet open={sheet} onClose={() => setSheet(false)} />
    </div>
  );
}

function EntryView({ entry: e, fields, detail }: { entry: EntrySummary; fields: EntryField[] | null; detail: EntryDetail | null }) {
  const kind = KINDS[e.kind];
  const href = safeUrl(e.url);
  const remove = () =>
    void vault
      .remove(e.id)
      .then(() => toast("Moved to Recently deleted", { action: { label: "Undo", onClick: () => tryUndo(() => vault.restore(e.id).catch((err: unknown) => (err instanceof VaultLocked ? undefined : Promise.reject(err)))) } }))
      .catch(failed);
  return (
    <article className="vt-entry" aria-label={e.title}>
      <header className="vt-entry-head">
        <span className={`vt-tile lg kind-${e.kind}`} aria-hidden>
          <kind.icon />
        </span>
        <div className="vt-entry-names">
          <h2 className="vt-entry-title" translate="no">
            {e.title}
          </h2>
          <p className="faint">
            {kind.label} · changed {relativeTime(e.updated_at)}
          </p>
        </div>
        <div className="vt-entry-tools">
          <button type="button" className="btn" disabled={!fields} onClick={() => vault.startEdit()}>
            <Pencil /> Edit
          </button>
          <button type="button" className="btn icon ghost" aria-label="Delete entry" title="Move to Recently deleted" onClick={remove}>
            <Trash2 />
          </button>
        </div>
      </header>
      {e.has_secret && (
        <button type="button" className="btn primary vt-copy" id="vault-copy" onClick={() => copySecret(e)}>
          <Copy /> Copy {kind.secret.toLowerCase()} {keyLabel("vault.copy") && <Keys combo={keyLabel("vault.copy")} />}
        </button>
      )}
      <div className="vt-rows">
        {e.username && <PlainRow label="User name" value={e.username} />}
        {e.has_secret && <HiddenRow id={e.id} what="secret" label={kind.secret} />}
        {e.url && (
          <PlainRow label="Web address" value={e.url}>
            {href && (
              <button type="button" className="btn icon ghost" aria-label="Open web address" title="Open in a new tab" onClick={() => openAddress(href)}>
                <ExternalLink />
              </button>
            )}
          </PlainRow>
        )}
        {fields?.map((f) => (f.hidden ? <HiddenRow key={f.id} id={e.id} what={`field:${f.id}`} label={f.name} /> : <PlainRow key={f.id} label={f.name} value={f.value ?? ""} />))}
        {e.has_notes && <HiddenRow id={e.id} what="notes" label="Notes" stacked />}
        {!e.username && !e.has_secret && !e.url && !e.has_notes && fields?.length === 0 && <p className="vt-nothing">Only a title so far.</p>}
      </div>
      {detail && <VaultHistory entry={detail} />}
    </article>
  );
}

function EntryForm({ draft: d }: { draft: Draft }) {
  const { entries } = useVault();
  const kind = KINDS[d.kind];
  const stored = entries?.find((e) => e.id === d.id);
  const v = d.values;
  const saving = d.state === "saving";
  const [making, setMaking] = useState(false);
  const secretField = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLInputElement>(null);
  useEffect(() => title.current?.focus(), []);
  const set = (part: Partial<Draft["values"]>) => vault.type(d.id, part);
  const setField = (id: string, part: Partial<EntryField>) => set({ fields: v.fields.map((f) => (f.id === id ? { ...f, ...part } : f)) });
  const save = (e?: FormEvent) => {
    e?.preventDefault();
    void vault.save(d.id).catch(failed);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !saving && !isDirty(d)) {
      e.stopPropagation();
      vault.dropDraft(d.id);
    }
  };
  return (
    <form className="vt-entry vt-edit" aria-label={d.isNew ? `New ${kind.label.toLowerCase()}` : "Edit entry"} onSubmit={save} onKeyDown={onKey} autoComplete="off">
      <header className="vt-entry-head">
        <span className={`vt-tile lg kind-${d.kind}`} aria-hidden>
          <kind.icon />
        </span>
        <div className="vt-entry-names">
          <h2 className="vt-entry-title">{d.isNew ? `New ${kind.label.toLowerCase()}` : "Edit"}</h2>
          <p className="faint" role="status">
            {saving && <Loader2 className="vt-spin" aria-hidden />}
            {saving ? "Saving… You can go on in the meantime." : d.state === "failed" ? "Not saved" : isDirty(d) ? "Not saved yet" : " "}
          </p>
        </div>
      </header>
      {d.state === "failed" && (
        <p className="vt-warn" role="alert">
          <span>
            <strong>Not saved.</strong> {d.error} What you typed is still here.
          </span>
        </p>
      )}
      <fieldset className="vt-fields" disabled={saving}>
        <label className="vt-field">
          Title
          <PlainInput ref={title} value={v.title} onChange={(e) => set({ title: e.target.value })} />
        </label>
        {d.kind !== "note" && (
          <label className="vt-field">
            User name
            <PlainInput value={v.username} onChange={(e) => set({ username: e.target.value })} />
          </label>
        )}
        {(d.kind !== "note" || stored?.has_secret) && (
          <div className="vt-field">
            <span id="vt-secret">{kind.secret}</span>
            {v.secret === null ? (
              <Kept has={!!stored?.has_secret} what={kind.secret.toLowerCase()} onChange={() => set({ secret: "" })} />
            ) : (
              <span className="vt-line">
                <span className="vt-gen">
                  <SecretInput ref={secretField} what={kind.secret.toLowerCase()} aria-labelledby="vt-secret" value={v.secret} onChange={(e) => set({ secret: e.target.value })} />
                  <button type="button" className="btn sm" aria-expanded={making} onClick={() => setMaking(!making)}>
                    <WandSparkles /> Generate
                  </button>
                </span>
                {!d.isNew && (
                  <button type="button" className="btn sm ghost" onClick={() => set({ secret: null })}>
                    Keep the old one
                  </button>
                )}
              </span>
            )}
            {making && v.secret !== null && (
              <Generator
                onClose={() => setMaking(false)}
                onUse={(secret) => {
                  set({ secret });
                  setMaking(false);
                  secretField.current?.focus();
                }}
              />
            )}
          </div>
        )}
        {d.kind !== "note" && (
          <label className="vt-field">
            Web address
            <PlainInput value={v.url} onChange={(e) => set({ url: e.target.value })} inputMode="url" />
          </label>
        )}
        {v.fields.map((f) => (
          <div key={f.id} className="vt-field vt-custom" role="group" aria-label={f.name || "New field"}>
            <span className="vt-line">
              <PlainInput aria-label="Field name" placeholder="Name of the field" value={f.name} onChange={(e) => setField(f.id, { name: e.target.value })} />
              <label className="vt-mini">
                <input type="checkbox" checked={f.hidden} disabled={f.value === null} onChange={(e) => setField(f.id, { hidden: e.target.checked })} /> Hidden
              </label>
              <button type="button" className="btn icon ghost sm" aria-label="Remove field" onClick={() => set({ fields: v.fields.filter((x) => x.id !== f.id) })}>
                <X />
              </button>
            </span>
            {f.value === null ? (
              <Kept has what="value" onChange={() => setField(f.id, { value: "" })} />
            ) : f.hidden ? (
              <SecretInput what="value" aria-label="Field value" value={f.value} onChange={(e) => setField(f.id, { value: e.target.value })} />
            ) : (
              <PlainInput aria-label="Field value" value={f.value} onChange={(e) => setField(f.id, { value: e.target.value })} />
            )}
          </div>
        ))}
        <div className="vt-field">
          <span id="vt-notes">Notes</span>
          {v.notes === null && stored?.has_notes ? (
            <span className="vt-line">
              <span className="vt-dots">••••••••</span>
              <button type="button" className="btn sm" onClick={() => void vault.loadNotes(d.id).catch(failed)}>
                Show and edit
              </button>
            </span>
          ) : (
            <PlainArea aria-labelledby="vt-notes" rows={d.kind === "note" ? 10 : 4} value={v.notes ?? ""} onChange={(e) => set({ notes: e.target.value })} />
          )}
        </div>
        <button type="button" className="btn sm ghost vt-add-field" onClick={() => set({ fields: [...v.fields, { id: crypto.randomUUID(), name: "", hidden: true, value: "" }] })}>
          <Plus /> Add a field
        </button>
      </fieldset>
      <div className="vt-foot">
        <button className="btn primary" disabled={saving || !v.title.trim()}>
          {saving ? "Saving…" : d.state === "failed" ? "Try again" : "Save"} {keyLabel("vault.save") && <Keys combo={keyLabel("vault.save")} />}
        </button>
        <button type="button" className="btn ghost" disabled={saving} onClick={() => vault.dropDraft(d.id)}>
          {isDirty(d) || d.isNew ? "Discard" : "Close"}
        </button>
      </div>
    </form>
  );
}

function Kept({ has, what, onChange }: { has: boolean; what: string; onChange: () => void }) {
  return (
    <span className="vt-line">
      <span className={has ? "vt-dots" : "faint"}>{has ? "••••••••" : "None"}</span>
      <button type="button" className="btn sm" onClick={onChange}>
        {has ? `Change ${what}` : `Add ${what}`}
      </button>
    </span>
  );
}

/** Saved in another window meanwhile: both versions, and nothing is overwritten without a click. */
function Conflict({ draft: d }: { draft: Draft }) {
  const { shown } = useVault();
  const theirs = d.theirs!;
  const v = d.values;
  const rows: { label: string; mine: ReactNode; other: ReactNode }[] = [];
  const plain = (label: string, mine: string, other: string) => mine !== other && rows.push({ label, mine: mine || "Empty", other: other || "Empty" });
  plain("Title", v.title, theirs.title);
  plain("User name", v.username, theirs.username);
  plain("Web address", v.url, theirs.url);
  for (const what of ["secret", "notes"] as const) {
    const mine = v[what];
    if (mine === null || mine === d.base[what]) continue; // not touched here: the other one stays
    const label = what === "notes" ? "Notes" : KINDS[d.kind].secret;
    const on = (key: string) => shown?.id === d.id && shown.what === key;
    const has = what === "notes" ? theirs.has_notes : theirs.has_secret;
    rows.push({
      label,
      mine: mine ? <Peek label={`your ${label.toLowerCase()}`} on={on(`mine:${what}`)} text={mine} show={() => vault.showTyped(d.id, what)} /> : "Empty",
      other: has ? <Peek label={`the other ${label.toLowerCase()}`} on={on(what)} text={on(what) ? shown!.value : ""} show={() => void vault.show(d.id, what).catch(failed)} /> : "Empty",
    });
  }
  const same = (a?: EntryField, b?: EntryField) => JSON.stringify(a) === JSON.stringify(b);
  for (const id of new Set([...v.fields, ...theirs.fields].map((f) => f.id))) {
    const [base, mine, other] = [d.base.fields, v.fields, theirs.fields].map((list) => list.find((f) => f.id === id));
    if (same(mine, other)) continue;
    const name = mine?.name || other?.name || "Field";
    const what = `field:${id}` as const;
    const on = (key: string) => shown?.id === d.id && shown.what === key;
    const renamed = mine && other && mine.name !== other.name;
    const cell = (f: EntryField | undefined, side: string, key: string, show: () => void) => {
      if (!f) return base ? "Removed" : "Not there";
      if (f.value === null && f === mine) return `${renamed ? `${f.name}: ` : ""}Not changed`;
      const text = f.hidden ? <Peek label={`${side} ${name.toLowerCase()}`} on={on(key)} text={on(key) ? shown!.value : ""} show={show} /> : f.value || "Empty";
      return renamed ? (
        <>
          {f.name}: {text}
        </>
      ) : (
        text
      );
    };
    rows.push({
      label: `Field “${name}”`,
      mine: cell(mine, "your", `mine:${what}`, () => vault.showTyped(d.id, what)),
      other: cell(other, "the other", what, () => void vault.show(d.id, what).catch(failed)),
    });
  }
  return (
    <section className="vt-entry" aria-label="Two versions of this entry">
      <header className="vt-entry-head">
        <div className="vt-entry-names">
          <h2 className="vt-entry-title">{theirs.deleted_at ? "Deleted in another window" : "Changed in another window"}</h2>
          <p className="muted">Nothing was overwritten. If you save yours, the other version stays in the history of the entry. If you keep the other one, what you typed is dropped. A field that only the other window added stays in any case.</p>
        </div>
      </header>
      <div className="vt-compare" role="table" aria-label="Differences">
        <div role="row" className="vt-compare-head">
          <span role="columnheader">What</span>
          <span role="columnheader">Yours, not saved</span>
          <span role="columnheader">In the vault now</span>
        </div>
        {rows.map((r, i) => (
          <div role="row" key={i}>
            <span role="rowheader">{r.label}</span>
            <span role="cell" data-side="Yours, not saved" translate="no">
              {r.mine}
            </span>
            <span role="cell" data-side="In the vault now" translate="no">
              {r.other}
            </span>
          </div>
        ))}
        {rows.length === 0 && <p className="vt-nothing">Both are the same.</p>}
      </div>
      <div className="vt-foot">
        <button type="button" className="btn primary" onClick={() => void vault.saveMine(d.id).catch(failed)}>
          {theirs.deleted_at ? "Restore it and save mine" : "Save my changes"}
        </button>
        <button type="button" className="btn" onClick={() => vault.keepTheirs(d.id)}>
          {theirs.deleted_at ? "Leave it deleted" : "Keep what is in the vault"}
        </button>
      </div>
    </section>
  );
}

function Peek({ label, on, text, show }: { label: string; on: boolean; text: string; show: () => void }) {
  return (
    <span className="vt-line">
      <span className={on ? "vt-shown vt-mono" : "vt-dots"}>{on ? text : "••••••••"}</span>
      <button type="button" className="btn icon ghost sm" aria-label={on ? `Hide ${label}` : `Show ${label}`} onClick={() => (on ? vault.hide() : show())}>
        {on ? <EyeOff /> : <Eye />}
      </button>
    </span>
  );
}
