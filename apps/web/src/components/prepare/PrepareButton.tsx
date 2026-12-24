/** "Prepare" on a meeting (B-180). */
import { ClipboardList } from "lucide-react";
import { openPrepare } from "../../lib/prepareStore";

export function PrepareButton({ m }: { m: { id: string; title: string } }) {
  return (
    <button type="button" className="btn icon sm ghost" aria-label={`Prepare: ${m.title}`} title="Prepare: what was agreed, what is open, what to say" onClick={() => openPrepare({ meetingId: m.id })}>
      <ClipboardList />
    </button>
  );
}
