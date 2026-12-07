import { toast } from "sonner";

/** After an Undo: say which links were left alone because they changed since the delete. */
export const skippedNote = (r: { skipped?: string[] }) => {
  if (r.skipped?.length) toast.info("Undone, but some links were left as you changed them", { description: r.skipped.join("; ") });
};
