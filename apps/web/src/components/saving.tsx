import { type ReactNode, useRef, useState } from "react";
import { toast } from "sonner";
import { errorText } from "../lib/errors";

/**
 * For a form that closes once it is saved: its fields cannot be changed while the save runs, so nothing can be typed
 * that would be lost when it closes. A save that fails says why and leaves the form as it was.
 */
export function useSaving() {
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const run = async (save: () => Promise<unknown>) => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      await save();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  return { saving, run };
}

/** Put the form's fields in this; it takes no room of its own. */
export function SavingFields({ saving, children }: { saving: boolean; children: ReactNode }) {
  return (
    <fieldset className="saving-fields" disabled={saving} aria-busy={saving}>
      {children}
    </fieldset>
  );
}
