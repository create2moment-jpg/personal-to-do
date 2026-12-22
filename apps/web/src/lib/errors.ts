/** Server messages are written for logs; people get a plain sentence with a next step. */
export function friendlyMessage(message: string): string {
  message = message.replace(/^Value error, /, "");
  const blocked = /^blocked by unfinished dependency: ['"](.+)['"]$/.exec(message);
  if (blocked) return `Can't complete this yet: it is waiting on “${blocked[1]}”. Finish that one first, or remove the dependency.`;
  if (message === "dependency would create a cycle") return "That would make two tasks wait on each other. Pick a different task.";
  const dup = /^project ['"](.+)['"] already exists$/.exec(message);
  if (dup) return `You already have a project called “${dup[1]}”. Choose another name.`;
  if (/^area ['"].*['"] not found$/.test(message)) return "That folder is gone.";
  if (message === "subtask nesting would create a cycle") return "A task can't become a subtask of its own subtask.";
  if (/^(Failed to fetch|NetworkError|Load failed)/i.test(message)) return "Can't reach Personal OS. Is it still running? Check your connection and try again.";
  return message;
}

/** Text for a toast from anything a failed call can throw. */
export function errorText(e: unknown): string {
  return friendlyMessage(e instanceof Error ? e.message : String(e));
}
