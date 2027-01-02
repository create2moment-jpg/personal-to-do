import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AppWindow, BellRing, CalendarClock, Check, CreditCard, FileBadge, KeyRound, type LucideIcon, Pencil, Plus, ScrollText, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { Dialog, EmptyState } from "../components/primitives";
import { useReminderPrefs } from "../components/Reminders";
import { api } from "../lib/api";
import type { RemindersHereOut, RenewalIn, RenewalOut } from "../lib/api.gen";
import { useRenewals } from "../lib/queries";
import { EVERY, everyLabel, KIND_LABEL, leftLabel, type RenewalKind } from "../lib/renewals";
import { useUi } from "../lib/ui-store";
import { addDays, cx, friendlyDate, isoDay } from "../lib/util";

const KIND_ICON: Record<RenewalKind, LucideIcon> = { subscription: CreditCard, password: KeyRound, licence: AppWindow, document: FileBadge, other: ScrollText };
const KINDS = Object.keys(KIND_LABEL) as RenewalKind[];
const REMIND = [3, 7, 14, 30, 60, 90];
const GROUPS: [RenewalOut["state"], string][] = [
  ["over", "Ran out"],
  ["soon", "Coming up"],
  ["later", "Later"],
];

/** What is being written: a new one (no id) or a change. Kept while the page is open, so closing the form by accident loses nothing. */
type Values = Required<RenewalIn>;
interface Draft extends Values {
  id: string | null;
  from: Values; // as it was when the form opened: only what was changed is sent
}

const changed = ({ id: _id, from, ...now }: Draft): Partial<Values> => Object.fromEntries(Object.entries(now).filter(([k, v]) => from[k as keyof Values] !== v));

const made = (id: string | null, from: Values): Draft => ({ ...from, id, from });
const blank = (): Draft => made(null, { name: "", kind: "subscription", due_on: addDays(isoDay(), 30), every_months: 12, remind_days: 14, cost: "", note: "" });
const draftOf = (r: RenewalOut): Draft => made(r.id, { name: r.name, kind: r.kind, due_on: r.due_on, every_months: r.every_months, remind_days: r.remind_days, cost: r.cost, note: r.note });
const said = (e: unknown) => (e instanceof Error ? e.message : "It was not saved.");

/** Subscriptions, passwords and papers with the day they run out. Names and days only: a password itself lives in the vault. */
export function RenewalsView() {
  const qc = useQueryClient();
  const ui = useUi();
  const { data: all = [], isLoading, isError } = useRenewals();
  const [kind, setKind] = useState<RenewalKind | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({}); // by id, "" for a new one
  const [openId, setOpenId] = useState<string | null>(null);
  const draft = openId === null ? null : drafts[openId];
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["renewals"] });
  const used = KINDS.filter((k) => all.some((r) => r.kind === k));
  const filter = kind && used.includes(kind) ? kind : null;
  const shown = filter ? all.filter((r) => r.kind === filter) : all;
  // the one that needs a look first gets the large tile at the top of its group
  const nearest = shown.reduce<RenewalOut | null>((a, r) => (!a || r.days_left < a.days_left ? r : a), null);

  const edit = (next: Draft) => {
    const key = next.id ?? "";
    // kept from before: what was typed, over the row as it is now
    setDrafts((all) => ({ ...all, [key]: all[key] ? { ...next, ...changed(all[key]) } : next }));
    setOpenId(key);
  };
  const close = (key: string) => {
    setOpenId(null);
    setDrafts(({ [key]: _gone, ...rest }) => rest);
  };

  const run = async (id: string, job: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(id);
    try {
      await job();
    } catch (e) {
      toast.error(said(e));
    } finally {
      setBusy(null);
      void refresh();
    }
  };

  const undo = (job: () => Promise<unknown>) => ({ label: "Undo", onClick: () => void job().then(refresh, (e) => (toast.error(said(e)), refresh())) });

  const renew = (r: RenewalOut) =>
    run(r.id, async () => {
      const next = await api.renewRenewal(r.id, r.due_on);
      toast.success(r.kind === "password" ? `${r.name}: changed` : `${r.name}: renewed`, {
        description: `Next on ${friendlyDate(next.due_on)}`,
        action: undo(() => api.unrenewRenewal(r.id, { seen_due: next.due_on, due_on: r.due_on, month_day: r.month_day, renewed_on: r.renewed_on })),
      });
    });

  const remove = (r: RenewalOut) =>
    run(r.id, async () => {
      await api.removeRenewal(r.id);
      toast.success(`${r.name} removed`, { action: undo(() => api.restoreRenewal(r.id)) });
    });

  return (
    <div className="page renewals-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Renewals</h1>
          <div className="page-sub">What runs out, and when. You are told in time.</div>
        </div>
        <button className="btn primary" onClick={() => edit(blank())}>
          <Plus /> Add
        </button>
      </header>

      <DesktopAlerts />

      {used.length > 1 && (
        <div className="segmented renew-filter" role="group" aria-label="Show">
          <button className={cx(!filter && "active")} aria-pressed={!filter} onClick={() => setKind(null)}>
            All
          </button>
          {used.map((k) => (
            <button key={k} className={cx(filter === k && "active")} aria-pressed={filter === k} onClick={() => setKind(k)}>
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
      )}

      {isError && <p role="alert">The list could not be read. Is the app still running?</p>}
      {!isLoading && !isError && all.length === 0 && (
        <EmptyState
          icon={CalendarClock}
          title="Nothing to keep an eye on yet"
          action={
            <button className="btn" onClick={() => edit(blank())}>
              Add the first one
            </button>
          }
        >
          Add a subscription, a password you have to change now and then, a licence or your passport.
        </EmptyState>
      )}

      {GROUPS.map(([state, title]) => {
        const rows = shown.filter((r) => r.state === state);
        if (!rows.length) return null;
        const first = rows.find((r) => r.id === nearest?.id);
        const rest = first ? rows.filter((r) => r !== first) : rows;
        const row = (r: RenewalOut, hero: boolean) => {
          const Icon = KIND_ICON[r.kind];
          const done = r.every_months ? (r.kind === "password" ? "Changed" : "Renewed") : "New date";
          return (
            <li key={r.id} className={cx("renew-row", r.state)}>
              <div className="renew-when">
                <strong>
                  {leftLabel(r.days_left)
                    .split(/(\d+)/)
                    .map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part))}
                </strong>
                <span>{friendlyDate(r.due_on)}</span>
              </div>
              <div className="renew-what">
                <div className="renew-name">{r.name}</div>
                <div className="renew-sub">
                  <Icon className="renew-icon" aria-label={KIND_LABEL[r.kind]} role="img" />
                  {[everyLabel(r.every_months), r.cost, r.note].filter(Boolean).join(", ")}
                </div>
              </div>
              <div className={cx("renew-actions", !hero && "quiet-actions")}>
                <button className={cx("btn", hero ? "primary" : "sm ghost")} disabled={busy !== null} onClick={() => (r.every_months ? void renew(r) : edit(draftOf(r)))} aria-label={`${done}: ${r.name}`}>
                  {r.every_months ? <Check /> : <CalendarClock />} {done}
                </button>
                {r.kind === "password" && (
                  <button className="btn sm ghost" onClick={() => ui.navigate("vault")} aria-label={`Open the vault for ${r.name}`}>
                    Vault
                  </button>
                )}
                <button className="btn icon sm ghost" onClick={() => edit(draftOf(r))} aria-label={`Edit ${r.name}`}>
                  <Pencil />
                </button>
                <button className="btn icon sm ghost" disabled={busy !== null} onClick={() => void remove(r)} aria-label={`Remove ${r.name}`}>
                  <Trash2 />
                </button>
              </div>
            </li>
          );
        };
        return (
          <section key={state} className="renew-group" aria-label={title}>
            <h2 className="section-label">{title}</h2>
            {first && (
              <div className="renew-top">
                <ul className={cx("card renew-hero", first.state)}>{row(first, true)}</ul>
                <YearStrip rows={shown} onOpen={(r) => edit(draftOf(r))} />
              </div>
            )}
            {rest.length > 0 && <ul className="card renew-list">{rest.map((r) => row(r, false))}</ul>}
          </section>
        );
      })}

      <Dialog open={!!draft} onClose={() => setOpenId(null)} label={draft?.id ? "Edit renewal" : "Add a renewal"} width={520}>
        {draft && (
          <RenewalForm
            draft={draft}
            onChange={(d) => setDrafts((all) => ({ ...all, [d.id ?? ""]: d }))}
            onCancel={() => close(draft.id ?? "")}
            onSaved={() => {
              close(draft.id ?? "");
              void refresh();
            }}
          />
        )}
      </Dialog>
    </div>
  );
}

/** The next twelve months, with a dot for everything that runs out in them. What already ran out waits in this month. */
function YearStrip({ rows, onOpen }: { rows: RenewalOut[]; onOpen: (r: RenewalOut) => void }) {
  const [year, month] = isoDay().split("-").map(Number) as [number, number];
  const monthsOn = (r: RenewalOut) => {
    const [y, m] = r.due_on.split("-").map(Number) as [number, number];
    return Math.max(0, (y - year) * 12 + m - month);
  };
  const later = rows.filter((r) => monthsOn(r) > 11).length;
  return (
    <div className="card renew-year" role="group" aria-label="The next twelve months">
      {Array.from({ length: 12 }, (_, i) => {
        const at = new Date(year, month - 1 + i, 1, 12);
        return (
          <div key={i} className="renew-month">
            {rows
              .filter((r) => monthsOn(r) === i)
              .sort((a, b) => b.days_left - a.days_left)
              .map((r) => {
                const label = `${r.name}: ${leftLabel(r.days_left)}, ${friendlyDate(r.due_on)}`;
                return (
                  <button key={r.id} className={cx("renew-dot", r.state)} aria-label={label} title={label} onClick={() => onOpen(r)}>
                    {Number(r.due_on.slice(8))}
                  </button>
                );
              })}
            <span>{at.toLocaleDateString(undefined, { month: "short" })}</span>
          </div>
        );
      })}
      {later > 0 && <p>{later} more after that</p>}
    </div>
  );
}

function RenewalForm({ draft, onChange, onCancel, onSaved }: { draft: Draft; onChange: (d: Draft) => void; onCancel: () => void; onSaved: () => void }) {
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const set = (p: Partial<Draft>) => onChange({ ...draft, ...p });
  const every = EVERY.some(([m]) => m === draft.every_months) ? EVERY : [...EVERY, [draft.every_months, everyLabel(draft.every_months)] as [number, string]];
  const remind = REMIND.includes(draft.remind_days) ? REMIND : [...REMIND, draft.remind_days].sort((a, b) => a - b);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || !draft.name.trim() || !draft.due_on) return;
    setSaving(true);
    setProblem("");
    const { id, from: _from, ...body } = draft;
    try {
      if (id) await api.updateRenewal(id, changed(draft));
      else await api.addRenewal(body);
      onSaved();
    } catch (err) {
      setProblem(said(err));
      setSaving(false);
    }
  };

  return (
    <form className="renew-form" onSubmit={(e) => void save(e)}>
      <h3>{draft.id ? "Edit" : "Add"}</h3>
      <div className="segmented" role="group" aria-label="Kind">
        {KINDS.map((k) => (
          <button key={k} type="button" className={cx(draft.kind === k && "active")} aria-pressed={draft.kind === k} onClick={() => set({ kind: k })}>
            {KIND_LABEL[k]}
          </button>
        ))}
      </div>
      <label>
        Name
        <input className="input" autoFocus maxLength={120} value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder={draft.kind === "password" ? "Work account" : "Cloud storage"} />
      </label>
      {draft.kind === "password" && <p className="renew-hint">Only the name goes here. Keep the password itself in the Vault: this list is not encrypted.</p>}
      <div className="renew-pair">
        <label>
          Runs out on
          <input className="input" type="date" required value={draft.due_on} onChange={(e) => set({ due_on: e.target.value })} />
        </label>
        <label>
          Then again
          <select className="select" value={draft.every_months} onChange={(e) => set({ every_months: Number(e.target.value) })}>
            {every.map(([m, label]) => (
              <option key={m} value={m}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="renew-pair">
        <label>
          Remind me
          <select className="select" value={draft.remind_days} onChange={(e) => set({ remind_days: Number(e.target.value) })}>
            {remind.map((d) => (
              <option key={d} value={d}>
                {d} days before
              </option>
            ))}
          </select>
        </label>
        <label>
          Cost
          <input className="input" maxLength={40} value={draft.cost} onChange={(e) => set({ cost: e.target.value })} placeholder="9.99 a month" />
        </label>
      </div>
      <label>
        Note
        <textarea className="input" rows={2} maxLength={500} value={draft.note} onChange={(e) => set({ note: e.target.value })} placeholder="Where to cancel, which account" />
      </label>
      {problem && <p role="alert">{problem}</p>}
      <div className="renew-foot">
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn primary" disabled={saving || !draft.name.trim() || !draft.due_on}>
          Save
        </button>
      </div>
    </form>
  );
}

/** Asks for desktop notifications once they are wanted, and says so when renewals are switched off in Settings. */
function DesktopAlerts() {
  const ui = useUi();
  const [prefs] = useReminderPrefs();
  const { data: here } = useQuery<RemindersHereOut>({ queryKey: ["reminders-here"], enabled: false });
  const [perm, setPerm] = useState<string>(() => ("Notification" in window ? Notification.permission : "unsupported"));
  if (!prefs.renewals)
    return (
      <p className="renew-alerts">
        <BellRing aria-hidden /> Messages about renewals are switched off.
        <button className="btn sm" onClick={() => ui.navigate("settings", "reminders")}>
          Open Settings
        </button>
      </p>
    );
  if (perm !== "default" || !here || (here.desktop && prefs.desktop)) return null; // ppos itself shows a notice then
  return (
    <p className="renew-alerts">
      <BellRing aria-hidden /> Also tell me on the desktop while I work in another window.
      <button className="btn sm" onClick={async () => setPerm(await Notification.requestPermission())}>
        Allow
      </button>
    </p>
  );
}
