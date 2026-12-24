import { keyHint } from "../../lib/keymap";
import { Group, Ungroup } from "lucide-react";
import { bounds, type BoardItem } from "../../lib/board";
import { group, groupsOf } from "../../lib/boardGroups";

export function GroupButtons({ items, sel, onGroup, onUngroup }: { items: BoardItem[]; sel: Set<string>; onGroup: () => void; onUngroup: () => void }) {
  return (
    <>
      {sel.size > 1 && group(items, sel) && (
        <button className="btn icon sm ghost" aria-label="Group" title={`Group: select and move them as one${keyHint("board.group")}`} onClick={onGroup}>
          <Group />
        </button>
      )}
      {groupsOf(sel, items).length > 0 && (
        <button className="btn icon sm ghost" aria-label="Ungroup" title={`Ungroup${keyHint("board.ungroup")}`} onClick={onUngroup}>
          <Ungroup />
        </button>
      )}
    </>
  );
}

/** A dashed frame around each group that something is selected in. */
export function GroupOutlines({ items, sel, zoom }: { items: BoardItem[]; sel: Set<string>; zoom: number }) {
  if (!sel.size) return null;
  const pad = 8 / zoom;
  return (
    <>
      {groupsOf(sel, items).map((members) => {
        const b = bounds(members);
        return b && <div key={String(members[0]!.style.group)} className="b-group" style={{ left: b.x - pad, top: b.y - pad, width: b.w + 2 * pad, height: b.h + 2 * pad, borderWidth: 1.5 / zoom }} />;
      })}
    </>
  );
}
