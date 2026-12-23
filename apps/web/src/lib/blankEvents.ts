/** How the plain-DOM button of a code block and Ctrl+K open the React dialog (components/blanks/BlanksHost). */
export const FILL_EVENT = "ppos:fill-blanks";
export const COMMANDS_EVENT = "ppos:commands";

export interface FillRequest {
  text: string;
  /** From a locked note: nothing is remembered. */
  locked: boolean;
}

export const askToFill = (request: FillRequest) => window.dispatchEvent(new CustomEvent<FillRequest>(FILL_EVENT, { detail: request }));
export const openCommands = () => window.dispatchEvent(new Event(COMMANDS_EVENT));
