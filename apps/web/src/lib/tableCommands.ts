/** What the table around the cursor of the open note offers in the command menu (Ctrl+K). */
export interface TableCommand {
  label: string;
  run: () => void;
}

let source: (() => TableCommand[]) | null = null;

/** Called by the note editor the cursor was last in; the function it returns takes the offer away again. */
export function offerTableCommands(commands: () => TableCommand[]): () => void {
  source = commands;
  return () => void (source === commands && (source = null));
}

export const tableCommands = (): TableCommand[] => source?.() ?? [];
