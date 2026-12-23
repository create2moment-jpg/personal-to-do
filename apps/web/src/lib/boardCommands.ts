/** What the board on screen offers in the command menu (Ctrl+K): the entries of its bars, by the same names. */
export interface BoardCommand {
  label: string;
  run: () => void;
}

let now: BoardCommand[] = [];

/** Called by the open board's bar; the function it returns takes them away again. */
export function offerBoardCommands(commands: BoardCommand[]): () => void {
  now = commands;
  return () => void (now === commands && (now = []));
}

export const boardCommands = () => now;
