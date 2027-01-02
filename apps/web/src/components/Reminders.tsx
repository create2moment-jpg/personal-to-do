import { BellRing } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import type { ReminderPrefsIn, RemindersHereOut } from "../lib/api.gen";
import { errorText } from "../lib/errors";
import { randomId } from "../lib/noteSaver";
import { useRenewals, useSettings, useToday } from "../lib/queries";
import { DEFAULT_PREFS, dueReminders, LOOK, type Reminder, type ReminderPrefs } from "../lib/reminders";
import { renewalKeys, renewalNews } from "../lib/renewals";
import { useUi } from "../lib/ui-store";
import { clockTime, isoDay } from "../lib/util";

const PREFS_KEY = "ppos.reminders.v1";
const FIRED_KEY = "ppos.reminders.fired";
const RENEWALS_KEY = "ppos.renewals.said"; // the steps already told, in this browser
const EVENT = "ppos-reminders-changed";

function loadPrefs(): ReminderPrefs {
  try {
    return { ...DEFAULT_PREFS, ...(JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<ReminderPrefs>) };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function useReminderPrefs() {
  const [prefs, setPrefs] = useState<ReminderPrefs>(loadPrefs);
  useEffect(() => {
    const sync = () => setPrefs(loadPrefs());
    const elsewhere = (e: StorageEvent) => e.key === PREFS_KEY && sync(); // another window
    window.addEventListener(EVENT, sync);
    window.addEventListener("storage", elsewhere);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener("storage", elsewhere);
    };
  }, []);
  const save = useCallback((next: ReminderPrefs) => {
    setPrefs(next);
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      /* per-device convenience: not persisted this time */
    }
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [prefs, save] as const;
}

function loadFired(day: string): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(FIRED_KEY) ?? "{}") as { day?: string; keys?: string[] };
    return new Set(raw.day === day ? raw.keys : []);
  } catch {
    return new Set();
  }
}

function loadSaid(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(RENEWALS_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h! * 60 + m!;
};

/** This page, to the server: several can be open, in several windows. */
const PAGE = randomId();
const PRESENTING = ".board-shell.presenting";
const granted = () => "Notification" in window && Notification.permission === "granted";

/** Can this page reach the owner? "quiet": something is being presented, and nothing may come over it. */
function canReach(): "yes" | "no" | "quiet" {
  if (document.querySelector(PRESENTING)) return "quiet";
  return granted() || (document.visibilityState === "visible" && document.hasFocus()) ? "yes" : "no";
}

/** Tells the server every half minute whether this page can, and learns what was said already, here or on the desktop. */
function useRemindersHere() {
  const q = useQuery({ queryKey: ["reminders-here"], queryFn: () => api.remindersHere(PAGE, canReach()), refetchInterval: 30_000, refetchIntervalInBackground: true, retry: false, staleTime: 0 });
  useEffect(() => {
    const gone = () => void api.remindersHere(PAGE, "gone", true).catch(() => undefined);
    window.addEventListener("pagehide", gone);
    return () => window.removeEventListener("pagehide", gone);
  }, []);
  return q;
}

const AGREED_KEY = "ppos.reminders.agreed";
function loadAgreed(): string | null {
  try {
    return localStorage.getItem(AGREED_KEY);
  } catch {
    return null;
  }
}
function saveAgreed(v: string) {
  try {
    localStorage.setItem(AGREED_KEY, v);
  } catch {
    /* compared again next time */
  }
}

const toServer = (p: ReminderPrefs) => ({ enabled: p.enabled, meetings: p.meetings, meeting_lead: p.meetingLead as 5, timeboxes: p.timeboxes, due_today: p.dueToday, renewals: p.renewals, desktop: p.desktop });
const fromServer = (p: NonNullable<RemindersHereOut["prefs"]>): ReminderPrefs => ({ enabled: p.enabled, meetings: p.meetings, meetingLead: p.meeting_lead, timeboxes: p.timeboxes, dueToday: p.due_today, renewals: p.renewals, desktop: p.desktop });

function hasPrefs(): boolean {
  try {
    return localStorage.getItem(PREFS_KEY) !== null;
  } catch {
    return false;
  }
}

/** Sends due reminders while a page can: the details in the app, outside it only a notice without names. The rest the server does. */
export function ReminderRunner() {
  const ui = useUi();
  const [prefs, savePrefs] = useReminderPrefs();
  const day = isoDay();
  const { data: today } = useToday(day);
  const { data: settings } = useSettings();
  const { data: renewals } = useRenewals();
  const { data: here, isPending, isError, dataUpdatedAt } = useRemindersHere();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  // The server speaks by the choices made in any browser. What both last agreed on is kept here: whoever differs from it has changed.
  const qc = useQueryClient();
  const serverPrefs = here?.prefs;
  useEffect(() => {
    if (isPending || isError) return;
    const mine = JSON.stringify(toServer(loadPrefs()));
    const theirs = serverPrefs ? JSON.stringify(toServer(fromServer(serverPrefs))) : null;
    const agreed = loadAgreed();
    if (mine === theirs) {
      if (agreed !== mine) saveAgreed(mine);
      return;
    }
    if (theirs !== null && (!hasPrefs() || mine === agreed)) {
      saveAgreed(theirs);
      savePrefs(fromServer(serverPrefs!)); // changed in another browser
      return;
    }
    if (!hasPrefs()) return; // nothing chosen anywhere: both have the same defaults
    void (async () => {
      await qc.cancelQueries({ queryKey: ["reminders-here"] }); // an answer from before this change must not take it back
      await api.saveReminderPrefs(JSON.parse(mine) as ReminderPrefsIn);
      saveAgreed(mine);
      qc.setQueryData<RemindersHereOut>(["reminders-here"], (h) => h && { ...h, prefs: JSON.parse(mine) as RemindersHereOut["prefs"] });
    })().catch(() => undefined); // tried again with the next answer
    // eslint-disable-next-line react-hooks/exhaustive-deps -- "serverPrefs" by its time: each answer is a new object
  }, [prefs, isPending, isError, dataUpdatedAt, savePrefs, qc]);

  const may = useCallback(() => {
    if (isPending) return false; // first what was said already
    return isError || !here?.desktop || canReach() !== "no";
  }, [isPending, isError, here]);
  const tell = useCallback((keys: string[]) => void api.remindersTold(keys).catch(() => undefined), []);

  useEffect(() => {
    if (!prefs.enabled || !today || !may()) return;
    const now = new Date();
    const fired = loadFired(day);
    for (const k of here?.told ?? []) fired.add(k);
    const due = dueReminders({
      now,
      day,
      localMinutes: toMin(clockTime(now)),
      workStart: toMin(settings?.work_start ?? "08:00"),
      meetings: today.meetings,
      tasks: today.tasks,
      // work due today that is planned for another day counts too (the list has older deadlines as well: those are not "today")
      dueToday: [...today.due_today_unscheduled, ...(today.due_elsewhere ?? []).filter((t) => t.due_date === day)].filter((t) => t.kind === "task"),
      prefs,
      fired,
    });
    if (!due.length) return;
    for (const r of due) {
      fired.add(r.key);
      const open = () => {
        if (r.target.kind === "task") ui.openTask(r.target.id);
        else ui.navigate(r.target.kind === "meetings" ? "meetings" : "today");
      };
      notify(r, open, { hinted: here?.quiet || here?.hinted.includes(r.key) });
    }
    try {
      localStorage.setItem(FIRED_KEY, JSON.stringify({ day, keys: [...fired] }));
    } catch {
      /* may repeat after a reload */
    }
    tell(due.map((r) => r.key));
  }, [tick, today, prefs, settings, day, ui, here, may, tell]);

  useEffect(() => {
    // said in this browser, and the server does not know: before it could be told, or telling it failed
    if (!here || !renewals) return;
    const said = loadSaid();
    const unknown = renewalKeys(renewals).filter((k) => said.includes(k) && !here.told.includes(k));
    if (unknown.length) tell(unknown);
  }, [renewals, here, tell]);

  useEffect(() => {
    if (!prefs.renewals || !renewals || !may()) return;
    if (document.querySelector(PRESENTING)) return; // not over somebody's slides: the next look comes in half a minute
    const news = renewalNews(renewals, [...loadSaid(), ...(here?.told ?? [])]);
    if (!news) return;
    try {
      localStorage.setItem(RENEWALS_KEY, JSON.stringify(news.said));
    } catch {
      return; // said again and again would be worse than the count in the sidebar
    }
    tell(news.fresh);
    // the page itself shows it already
    if (!window.location.hash.startsWith("#/renewals")) notify(news, () => ui.navigate("renewals"), { stay: true, hinted: here?.quiet || news.fresh.every((k) => here?.hinted.includes(k)) });
  }, [tick, renewals, prefs.renewals, ui, here, may, tell]);
  return null;
}

/**
 * In the app with its details, which wait there until the window is looked at. While it is not, the desktop shows a notice
 * without names. "stay": said only once, so it waits to be closed. "hinted": the notice was shown already, or something is being presented.
 */
export function notify(r: Pick<Reminder, "title" | "body" | "hint">, onClick?: () => void, { stay = false, hinted = false }: { stay?: boolean; hinted?: boolean } = {}) {
  const away = document.visibilityState !== "visible" || !document.hasFocus();
  if (granted() && away && !hinted && !document.querySelector(PRESENTING)) {
    try {
      const n = new Notification("Personal OS", { body: r.hint, tag: "ppos-reminder" });
      n.onclick = () => {
        window.focus();
        onClick?.();
        n.close();
      };
    } catch {
      /* the message in the app is there */
    }
  }
  if (document.querySelector(PRESENTING)) toast(r.hint, { icon: <BellRing size={16} />, duration: 10_000 });
  else toast(r.title, { description: r.body, icon: <BellRing size={16} />, duration: stay ? Infinity : 15_000, closeButton: stay, action: onClick ? { label: "Open", onClick } : undefined });
}

/** Settings → Reminders. */
export function ReminderSettings() {
  const [prefs, save] = useReminderPrefs();
  const [perm, setPerm] = useState<string>(() => ("Notification" in window ? Notification.permission : "unsupported"));
  const set = (p: Partial<ReminderPrefs>) => save({ ...prefs, ...p });
  const { data: here } = useQuery<RemindersHereOut>({ queryKey: ["reminders-here"], enabled: false }); // asked by the runner
  const testDesktop = () =>
    api.testReminder().then(
      (r) => (r.problem ? toast.error(r.problem) : toast.success("Sent. It should be on your desktop now.")),
      (e: unknown) => toast.error(errorText(e)),
    );
  return (
    <section className="card settings-section" aria-label="Reminders">
      <h3 style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <BellRing size={16} /> Reminders
      </h3>
      <p>A small message with the details while you look at the app. Outside it only a notice without names, such as “Something starts in 5 min”.</p>
      <label className="setting-row">
        <div>
          <div className="s-label">Remind me</div>
          <div className="s-help">Off by default.</div>
        </div>
        <input type="checkbox" className="check" checked={prefs.enabled} onChange={(e) => set({ enabled: e.target.checked })} aria-label="Turn reminders on" />
      </label>
      <fieldset className="reminder-opts" disabled={!prefs.enabled}>
        <label>
          <input type="checkbox" checked={prefs.meetings} onChange={(e) => set({ meetings: e.target.checked })} /> Before meetings I attend:
          <select className="select" value={prefs.meetingLead} onChange={(e) => set({ meetingLead: Number(e.target.value) })} aria-label="Minutes before a meeting">
            {[1, 2, 5, 10, 15].map((m) => (
              <option key={m} value={m}>
                {m} min
              </option>
            ))}
          </select>
        </label>
        <label>
          <input type="checkbox" checked={prefs.timeboxes} onChange={(e) => set({ timeboxes: e.target.checked })} /> When a timeboxed task starts
        </label>
        <label>
          <input type="checkbox" checked={prefs.dueToday} onChange={(e) => set({ dueToday: e.target.checked })} /> What is due today, at the start of my workday
        </label>
      </fieldset>
      <label className="setting-row">
        <div>
          <div className="s-label">Renewals</div>
          <div className="s-help">When something on the Renewals page comes up, a week before, the day before and on the day.</div>
        </div>
        <input type="checkbox" className="check" checked={prefs.renewals} onChange={(e) => set({ renewals: e.target.checked })} aria-label="Messages about renewals" />
      </label>
      <label className="setting-row">
        <div>
          <div className="s-label">While the page is closed</div>
          <div className="s-help">{here?.problem || "The desktop shows a notice without names, as long as ppos is running. Open the app to see what it is about."}</div>
        </div>
        <input type="checkbox" className="check" checked={prefs.desktop} onChange={(e) => set({ desktop: e.target.checked })} aria-label="Notices while the page is closed" />
      </label>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        {perm !== "granted" && perm !== "unsupported" && (
          <button className="btn sm" onClick={async () => setPerm(await Notification.requestPermission())}>
            Allow desktop notifications
          </button>
        )}
        <span className="faint" style={{ fontSize: "0.82rem" }}>
          Desktop notifications: {perm === "granted" ? "allowed" : perm === "denied" ? "blocked in the browser settings" : perm === "unsupported" ? "not supported here" : "not allowed yet"}
        </span>
        <button className="btn sm ghost" onClick={() => notify({ title: "Reminder test", body: "This is how reminders look.", hint: LOOK })}>
          Send a test
        </button>
        {here && !here.problem && (
          <button className="btn sm ghost" onClick={() => void testDesktop()}>
            Test the desktop notice
          </button>
        )}
      </div>
    </section>
  );
}
