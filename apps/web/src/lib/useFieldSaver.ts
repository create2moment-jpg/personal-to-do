import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { FieldSaver, type FieldStore } from "./fieldSaver";
import { registerUnsaved } from "./unsaved";

function browserStore(): FieldStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * A text field that saves itself and never loses what was typed (see fieldSaver.ts).
 * `server` is the text the server has (undefined while it loads). Returns the text to show, how to change it,
 * and `flush` to save at once (blur, before another action).
 */
export function useFieldSaver(opts: {
  storageKey: string;
  label: string;
  server: string | undefined;
  send: (value: string, base: string, keepalive: boolean) => Promise<unknown>;
  fetchServer: () => Promise<string>;
  onSaved?: (value: string) => void;
  readOnly?: boolean;
}) {
  const [value, setValue] = useState(opts.server ?? "");
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const saver = useRef<FieldSaver | null>(null);
  if (!saver.current) {
    const toastId = `field-${opts.storageKey}`;
    saver.current = new FieldSaver(
      {
        key: opts.storageKey,
        store: browserStore(),
        send: (v, b, k) => optsRef.current.send(v, b, k),
        fetchServer: () => optsRef.current.fetchServer(),
        onSaved: (v) => optsRef.current.onSaved?.(v),
        onValue: (v) => setValue(v),
        notify: (e) => {
          const label = optsRef.current.label;
          if (e.kind === "error") toast.error(`${label} not saved yet: ${e.message}`, { id: toastId, duration: Infinity, description: "What you typed is kept on this device and sent again.", action: { label: "Retry", onClick: e.retry } });
          else if (e.kind === "ok") toast.success(`${label} saved`, { id: toastId });
          else if (e.kind === "conflict") toast.warning(`${label} was changed elsewhere — both texts are kept`, { id: toastId, duration: 12_000, description: "Yours is under a “Conflict copy” line. Edit it down to what you want." });
          else toast(`Restored ${label.toLowerCase()} you typed earlier`, { id: toastId, description: "It had not been saved." });
        },
      },
      opts.server ?? "",
    );
  }
  const s = saver.current;

  // the server's text arrived (or changed): first time, bring back an unsaved copy; later, follow it when nothing of ours waits
  const first = useRef(true);
  useEffect(() => {
    if (opts.server === undefined) return;
    if (first.current) {
      first.current = false;
      if (!s.recover(opts.server)) setValue(opts.server);
      return;
    }
    s.adopt(opts.server);
    setValue(s.value);
  }, [opts.server, s]);

  useEffect(() => {
    s.open();
    const hide = () => void s.flush(true);
    const onVis = () => {
      if (document.visibilityState === "hidden") hide();
      else if (s.dirty) void s.flush();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", hide);
    const unregister = registerUnsaved(() => s.dirty);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", hide);
      unregister();
      void s.flush(true); // leaving the screen
      s.close();
    };
  }, [s]);

  return {
    value,
    change: (v: string) => {
      if (optsRef.current.readOnly) return;
      setValue(v);
      s.change(v);
    },
    flush: () => s.flush(),
    /** Set the text and save it now (a button wrote it). */
    setNow: (v: string) => {
      setValue(v);
      s.change(v);
      return s.flush();
    },
    saver: s,
  };
}
