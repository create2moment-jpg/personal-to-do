/** The person a task is with, small, on its card (B-180). */
import { UserRound } from "lucide-react";
import { usePeople } from "../../lib/queries";
import type { Task } from "../../lib/types";
import { withName } from "../../lib/withStore";

export function WithName({ task }: { task: Task }) {
  const { data: people = [] } = usePeople();
  const name = withName(task, people);
  if (!name) return null;
  return (
    <span className="t-with" title={`With ${name}`}>
      <UserRound aria-hidden />
      <span className="sr-only">With </span>
      <span className="t-with-name">{name}</span>
    </span>
  );
}
