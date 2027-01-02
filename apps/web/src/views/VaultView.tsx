import { keyHint, keyLabel, pressed } from "../lib/keymap";
import { ArrowLeft, Lock, Settings2, Trash2, Plus, Search, ShieldOff } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { copySecret, copyUser, failed, KINDS, VaultEntry } from "../components/vault/VaultEntry";
import { VaultDeleted } from "../components/vault/VaultDeleted";
import { VaultSettings } from "../components/vault/VaultSettings";
import { ForgotPassphrase } from "../components/vault/VaultForgot";
import { StartFrom } from "../components/vault/VaultStartFrom";
import { CreateVault, PassphraseNow, UnlockVault, VersionsOnly } from "../components/vault/VaultGate";
import { minutesLeft, useSecond } from "../components/vault/VaultClip";
import { PlainInput } from "../components/vault/fields";
import { EmptyState, Kbd } from "../components/primitives";
import { errorText } from "../lib/errors";
import { cx } from "../lib/util";
import { type EntryKind, type EntrySummary, isDirty, searchEntries, type SyncState, useVault, vault } from "../lib/vault";

/** Passwords, keys and private notes. All the data is in lib/vault.ts, in memory only. */
export function VaultView() {
  const s = useVault();
  const [problem, setProblem] = useState("");
  const [other, setOther] = useState(false);
  const [forgot, setForgot] = useState(false);
  useEffect(() => {
    const ask = () => {
      if (!document.hidden) vault.refreshStatus().then(() => setProblem(""), (e: unknown) => setProblem(errorText(e)));
    };
    ask();
    window.addEventListener("focus", ask); // another window may have made, opened or locked it
    return () => {
      window.removeEventListener("focus", ask);
      vault.hide(); // leaving the page hides what was shown
    };
  }, []);

  if (s.refused) {
    return (
      <div className="vt-gate" data-no-voice="">
        <EmptyState icon={ShieldOff} title="The vault is not available here">
          {s.refused}
        </EmptyState>
      </div>
    );
  }
  if (!s.status) {
    return (
      <div className="vt-gate" data-no-voice="">
        {problem ? (
          <EmptyState icon={ShieldOff} title="The vault does not answer">
            {problem}
          </EmptyState>
        ) : (
          <p className="faint" role="status">
            Looking for the vault…
          </p>
        )}
      </div>
    );
  }
  if (forgot) return <ForgotPassphrase onClose={() => setForgot(false)} />; // stays after the reset: it shows the new code
  if (s.open) return <OpenVault />;
  if (s.status.state === "none") return other ? <StartFrom onBack={() => setOther(false)} /> : <CreateVault onOther={() => setOther(true)} />;
  if (s.status.state === "versions_only") return <VersionsOnly versions={s.status.versions} onForgot={s.status.recovery ? () => setForgot(true) : undefined} />;
  return <UnlockVault onForgot={() => setForgot(true)} />;
}

const isField = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

function OpenVault() {
  const { entries, selected, drafts, status, deadline, problem, changed, wanted } = useVault();
  const [place, setPlace] = useState<"entries" | "deleted" | "settings">("entries");
  const [query, setQuery] = useState("");
  const [pane, setPane] = useState<"list" | "entry">("list"); // narrow screens show one of the two
  const search = useRef<HTMLInputElement>(null);
  const now = useSecond(true);
  // also what was typed for an entry that is gone (deleted in another window): it must stay in reach
  const newOnes = Object.values(drafts).filter((d) => d.isNew || (entries && isDirty(d) && !entries.some((e) => e.id === d.id)));
  const found = useMemo(() => searchEntries(entries ?? [], query), [entries, query]);
  const ids = useMemo(() => [...newOnes.map((d) => d.id), ...found.map((e) => e.id)], [newOnes, found]);

  const current = found.find((e) => e.id === selected);
  // the rest of the entry, once the choice has settled (arrow keys held down ask once)
  useEffect(() => {
    if (!selected) return;
    const t = window.setTimeout(() => void vault.readSelected().catch(failed), 120);
    return () => window.clearTimeout(t);
  }, [selected]);
  // what was typed before a lock comes back to the front
  useEffect(() => {
    const left = Object.keys(vault.get().drafts)[0];
    if (left && !vault.get().selected) {
      vault.select(left);
      setPane("entry");
    } else search.current?.focus({ preventScroll: true });
  }, []);

  const find = (q: string) => {
    setQuery(q);
    setPlace("entries");
    const hits = searchEntries(vault.get().entries ?? [], q);
    if (q.trim() && !hits.some((e) => e.id === selected)) vault.select(hits[0]?.id ?? null);
  };
  const add = (kind: EntryKind) => {
    vault.startNew(kind);
    setPlace("entries");
    setPane("entry");
  };
  const pick = (id: string) => {
    vault.select(id);
    setPlace("entries");
    setPane("entry");
  };
  const [wayBack, setWayBack] = useState(false); // from the empty vault: the settings open with its set-up
  const go = (to: "deleted" | "settings", setUp = false) => {
    setWayBack(setUp);
    vault.select(null);
    setPlace(to);
    setPane("entry");
  };
  useEffect(() => {
    if (wanted !== "new") return;
    vault.want(null);
    vault.startNew("login");
    setPlace("entries");
    setPane("entry");
  }, [wanted]);

  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e) => {
    if (e.isComposing || document.querySelector('[role="dialog"]')) return;
    const own = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const inSearch = e.target === search.current;
    const typing = isField(e.target) && !inSearch;
    const inPage = e.target === document.body || (e.target instanceof Element && e.target.closest("#main") !== null);
    if (!inPage) return;
    const loose = inSearch || e.target === document.body || (e.target instanceof Element && (e.target.id === "main" || e.target.closest(".vt-items") !== null));
    if (pressed(e, "vault.lock")) {
      own();
      void vault.lock().catch(failed);
    } else if (pressed(e, "vault.new")) {
      own();
      add("login");
    } else if (pressed(e, "vault.save") && selected && drafts[selected]) {
      own(); // wherever the focus is: the form is on the screen
      if (drafts[selected]!.state !== "conflict") void vault.save(selected).catch(failed);
    } else if (typing) {
      return;
    } else if (pressed(e, "vault.copy") || pressed(e, "vault.user")) {
      const marked = inSearch ? search.current!.selectionStart !== search.current!.selectionEnd : String(window.getSelection()) !== "";
      if (marked || !current || drafts[current.id]) return;
      if (pressed(e, "vault.copy")) {
        own();
        copySecret(current);
      } else {
        own();
        copyUser(current);
      }
    } else if ((e.ctrlKey || e.metaKey || e.altKey) && !pressed(e, "vault.search")) {
      return;
    } else if (!loose && (place !== "entries" || e.key.startsWith("Arrow"))) {
      return;
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (ids.length === 0) return;
      own();
      const at = selected ? ids.indexOf(selected) : -1;
      const next = at < 0 ? (e.key === "ArrowDown" ? 0 : ids.length - 1) : Math.min(ids.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)));
      setPlace("entries");
      vault.select(ids[next]!);
      document.getElementById(`vault-${ids[next]}`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && selected && (inSearch || e.target === document.body || (e.target as Element).id === "main")) {
      own();
      setPane("entry");
      window.setTimeout(() => document.getElementById("vault-copy")?.focus(), 0);
    } else if (e.key === "Escape") {
      if (vault.get().shown) {
        own();
        vault.hide();
      } else if (query) {
        own();
        setQuery("");
      } else if (pane === "entry") {
        own();
        setPane("list");
        search.current?.focus();
      }
    } else if (!inSearch && pressed(e, "vault.search")) {
      own();
      setPane("list");
      search.current?.focus();
      search.current?.select();
    } else if (!inSearch && e.key.length === 1 && /[\p{L}\p{N}]/u.test(e.key)) {
      e.stopImmediatePropagation(); // not a shortcut of the app here: the letter goes into the search field
      setPane("list");
      search.current?.focus();
      search.current?.select();
    }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, []);

  const saving = Object.values(drafts).some((d) => d.state === "saving");
  return (
    <div className="vt" data-pane={pane} data-no-voice="">
      <header className="vt-bar">
        <h1 className="vt-bar-title">Vault</h1>
        {saving && (
          <span className="chip" role="status">
            Saving…
          </span>
        )}
        <span className={cx("vt-bar-left", deadline - now < 60_000 && "low")} title="Using the vault starts the time again">
          Locks in <b>{minutesLeft(deadline - now)}</b>
        </span>
        <button type="button" className="btn" onClick={() => void vault.lock().catch(failed)} title={`Lock in every window${keyHint("vault.lock")}`}>
          <Lock /> Lock now
        </button>
        {!!status?.idle_minutes && (
          <i className={cx("vt-bar-time", deadline - now < 60_000 && "low")} aria-hidden style={{ transform: `scaleX(${Math.min(1, Math.max(0, (deadline - now) / (status.idle_minutes * 60_000)))})` }} />
        )}
      </header>
      {status?.weak && <p className="vt-banner">Saved with less protection than usual, because the computer was busy. The next save tries again.</p>}
      {place !== "settings" && syncNeedsMe(status?.sync) && (
        <div className="vt-banner">
          <span>
            Sync with Git: {status!.sync.message ?? status!.sync.notice ?? "an entry was changed on two computers, both values are kept."}
          </span>
          <button type="button" className="btn sm" onClick={() => go("settings")}>
            Look
          </button>
        </div>
      )}
      <div className="vt-body">
        <aside className="vt-list" aria-label="Entries">
          <div className="vt-list-top">
            <div className="search-input">
              <Search aria-hidden />
              <PlainInput
                ref={search}
                role="combobox"
                aria-expanded
                aria-controls="vault-entries"
                aria-activedescendant={selected ? `vault-${selected}` : undefined}
                aria-label="Search titles and addresses"
                placeholder="Search"
                value={query}
                onChange={(e) => find(e.target.value)}
              />
              {!query && keyLabel("vault.search") && <Kbd>{keyLabel("vault.search")}</Kbd>}
            </div>
            <NewEntry onAdd={add} />
          </div>
          <div className="vt-items" id="vault-entries" role="listbox" aria-label="Entries">
            {newOnes.map((d) => (
              <Item key={d.id} id={d.id} kind={d.kind} title={d.values.title || `New ${KINDS[d.kind].label.toLowerCase()}`} sub="" unsaved active={selected === d.id} onPick={pick} />
            ))}
            {found.map((e) => (
              <Item key={e.id} id={e.id} kind={e.kind} title={e.title} sub={subline(e)} unsaved={!!drafts[e.id] && isDirty(drafts[e.id]!)} active={selected === e.id} onPick={pick} />
            ))}
            {!entries &&
              (problem ? (
                <div className="vt-warn" role="alert">
                  <span>The entries could not be loaded. {problem}</span>
                  <button type="button" className="btn sm" onClick={() => void vault.loadEntries().catch(() => undefined)}>
                    Try again
                  </button>
                </div>
              ) : (
                <p className="vt-nothing" role="status">
                  Loading…
                </p>
              ))}
            {entries && query && found.length === 0 && <p className="vt-nothing">Nothing found in titles and addresses.</p>}
            {entries && !query && ids.length === 0 && <p className="vt-nothing">No entries yet.</p>}
          </div>
          <nav className="vt-places" aria-label="Vault">
            <button type="button" className="btn ghost" aria-current={place === "deleted" ? "page" : undefined} onClick={() => go("deleted")}>
              <Trash2 /> Recently deleted
            </button>
            <button type="button" className="btn ghost" aria-current={place === "settings" ? "page" : undefined} onClick={() => go("settings")}>
              <Settings2 /> Vault settings
            </button>
          </nav>
        </aside>
        <section className="vt-pane" aria-label="Entry">
          <button type="button" className="btn sm ghost vt-back" onClick={() => setPane("list")}>
            <ArrowLeft /> All entries
          </button>
          {changed && place !== "settings" && (
            <div className="vt-entry vt-entry-note">
              <PassphraseNow />
            </div>
          )}
          {place === "deleted" ? <VaultDeleted /> : place === "settings" ? <VaultSettings key={String(wayBack)} onPick={pick} wayBack={wayBack} /> : <VaultEntry onWayBack={() => go("settings", true)} />}
        </section>
      </div>
    </div>
  );
}

/** Said outside the settings too: it does not go on without the owner. */
const syncNeedsMe = (s?: SyncState) => !!s && s.state !== "paused" && (s.state === "problem" || s.reason === "passphrase" || s.reason === "weak_passphrase" || s.both_changed.length > 0 || s.notice !== null);

const subline = (e: EntrySummary) => e.username || e.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") || KINDS[e.kind].label;

function Item({ id, kind, title, sub, unsaved, active, onPick }: { id: string; kind: EntryKind; title: string; sub: string; unsaved: boolean; active: boolean; onPick: (id: string) => void }) {
  const Icon = KINDS[kind].icon;
  return (
    <div id={`vault-${id}`} role="option" aria-selected={active} className={cx("vt-item", active && "active", unsaved && "unsaved")} onClick={() => onPick(id)}>
      <span className={`vt-tile kind-${kind}`} aria-hidden>
        <Icon />
      </span>
      <span className="vt-item-text" translate="no">
        <span className="vt-item-title">{title}</span>
        {sub && <span className="vt-item-sub">{sub}</span>}
      </span>
      {unsaved && <span className="chip orange">Not saved</span>}
    </div>
  );
}

function NewEntry({ onAdd }: { onAdd: (kind: EntryKind) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", away);
    window.addEventListener("focusin", away);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("focusin", away);
    };
  }, [open]);
  return (
    <div className="vt-new" ref={box}>
      <button type="button" className="btn primary" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(!open)} title={`New entry${keyHint("vault.new")}`}>
        <Plus /> New
      </button>
      {open && (
        <div className="vt-menu" role="group" aria-label="New entry">
          {(Object.keys(KINDS) as EntryKind[]).map((k) => {
            const { icon: Icon, label } = KINDS[k];
            return (
              <button
                key={k}
                type="button"
                className="btn ghost"
                onClick={() => {
                  setOpen(false);
                  onAdd(k);
                }}
              >
                <Icon /> {label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
