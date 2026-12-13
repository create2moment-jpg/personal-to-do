import { BookOpen, CircleCheck, Compass, Layers, type LucideIcon } from "lucide-react";
import { KIND_META, trailChip } from "../lib/roadmap";
import { useTrails } from "../lib/queries";
import type { Task, TaskKind } from "../lib/types";
import { cx } from "../lib/util";
import "../styles/roadmap.css";

export const KIND_ICON: Record<TaskKind, LucideIcon> = { initiative: Compass, epic: Layers, story: BookOpen, task: CircleCheck };

/** The level of an item: a distinct colour and icon each (never colour alone: the word is there too). */
export function KindBadge({ kind, iconOnly, className }: { kind: TaskKind; iconOnly?: boolean; className?: string }) {
  const Icon = KIND_ICON[kind];
  return (
    <span className={cx("kind-badge", `k-${kind}`, iconOnly && "icon-only", className)} title={KIND_META[kind].label}>
      <Icon aria-hidden />
      {iconOnly ? <span className="sr-only">{KIND_META[kind].label}</span> : <span>{KIND_META[kind].label}</span>}
    </span>
  );
}

/** "Epic › Story" on a card of a task that sits under an epic or a story (nothing when it does not). */
export function TrailChip({ task }: { task: Pick<Task, "id"> }) {
  const { data } = useTrails();
  const trail = data?.[task.id];
  const chip = trailChip(trail);
  if (!chip) return null;
  const near = trail![trail!.length - 1]!;
  return (
    <span className={cx("trail-chip", `k-${near.kind}`)} title={chip.full} data-trail={chip.text}>
      <Layers aria-hidden />
      <span className="trail-text">{chip.text}</span>
    </span>
  );
}
