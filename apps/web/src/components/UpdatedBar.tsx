import { useState } from "react";
import { saveAndReload } from "../lib/updateRun";

/** The server runs another version than this page was loaded from: saving is refused until it reloads. */
export function UpdatedBar() {
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = async () => {
    setBusy(true);
    setUnsaved(await saveAndReload());
    setBusy(false);
  };
  return (
    <div className="conn-banner calm" role="status" data-testid="updated-bar">
      Personal OS was updated: reload to go on.{" "}
      <button className="btn sm" disabled={busy} onClick={() => void reload()}>
        Reload
      </button>
      {unsaved && (
        <>
          {" "}
          Not saved yet: {unsaved}.{" "}
          <button className="btn sm" onClick={() => window.location.reload()}>
            Reload anyway
          </button>
        </>
      )}
    </div>
  );
}
