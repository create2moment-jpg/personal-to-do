/** The occasions, in the sidebar under Reviews (B-180). */
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { api } from "../../lib/api";
import { dialogueArg, KIND_NAME, openNewDialogue } from "../../lib/dialogues";
import { useUi } from "../../lib/ui-store";
import { cx, friendlyDate, isoDay } from "../../lib/util";

export function DialogueList({ selected }: { selected?: string }) {
  const ui = useUi();
  const { data: all = [] } = useQuery({ queryKey: ["dialogues"], queryFn: api.dialogues });
  const today = isoDay();
  const groups = [
    ["Coming", all.filter((d) => d.day >= today).reverse()],
    ["Earlier", all.filter((d) => d.day < today)],
  ] as const;
  return (
    <>
      <button type="button" className="btn sm block dlg-add" onClick={() => openNewDialogue()}>
        <Plus /> New review or dialogue
      </button>
      {groups.map(
        ([name, list]) =>
          list.length > 0 && (
            <div key={name}>
              <div className="section-label review-group">{name}</div>
              {list.map((d) => (
                <button key={d.id} className={cx("note-item", d.id === selected && "active")} aria-current={d.id === selected || undefined} onClick={() => ui.navigate("reviews", dialogueArg(d.id))}>
                  <span className="n-title">{d.title}</span>
                  <span className="n-meta">{[friendlyDate(d.day), d.person || (d.title === KIND_NAME[d.kind] ? "" : KIND_NAME[d.kind])].filter(Boolean).join(" · ")}</span>
                </button>
              ))}
            </div>
          ),
      )}
    </>
  );
}
