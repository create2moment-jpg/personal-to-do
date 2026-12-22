/** The way back into the vault (docs/specs/vault.md, section 14): what the page says and checks. The server decides. */

export const QUESTIONS = 3;

export interface RecoveryInfo {
  /** `missing`: set up, but its file is on another computer. `unfit`: the file here does not belong to the vault as it is now. */
  state: "off" | "on" | "missing" | "unfit";
  email: string;
  email_hint: string;
  made_at: string | null;
  questions: string[];
  /** A new code was made and not typed back yet. */
  waiting: boolean;
}
/** For somebody who is locked out: needs no passphrase. */
export interface RecoveryOffer {
  available: boolean;
  questions: string[];
  email_hint: string;
  made_at: string | null;
  from_elsewhere: boolean;
}
export type OldCode = "none" | "current" | "older";
export interface RecoveryDone extends RecoveryInfo {
  passphrase_changed: boolean;
  old_code_opens: OldCode;
}

/** Only letters and digits count, without case and accents (as `normalise` in domain/vault_recovery.py). */
export const plain = (text: string) => text.normalize("NFKD").toUpperCase().toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "");
export const sameAnswer = (a: string, b: string) => plain(a) === plain(b);

/** What the server will refuse, said while it is typed. Empty: fine so far, or nothing typed yet. */
export function answerProblem(at: number, questions: string[], answers: string[]): string {
  const all = answers.map(plain);
  const mine = all[at] ?? "";
  if (!answers[at]?.trim()) return "";
  if ([...mine].length < 4) return "At least 4 letters or digits. A full sentence is much better.";
  if (/^\p{N}+$/u.test(mine) && [...mine].length < 8) return "Only a number: 8 digits or more, or better a full sentence.";
  if (questions.some((q) => plain(q).includes(mine))) return "This is in one of the questions, and the questions can be read by others.";
  if (all.some((a, i) => i !== at && a === mine)) return "The same as another answer.";
  if (all.some((a, i) => i !== at && a.includes(mine))) return "This is part of another answer.";
  return "";
}
export function questionProblem(at: number, questions: string[]): string {
  const mine = plain(questions[at] ?? "");
  return mine && questions.some((q, i) => i < at && plain(q) === mine) ? "The same as another question." : "";
}
export function setupReady(questions: string[], answers: string[]): boolean {
  return questions.every((q, i) => plain(q) !== "" && questionProblem(i, questions) === "" && plain(answers[i] ?? "") !== "" && answerProblem(i, questions, answers) === "");
}

export const HOW_TO_USE = [
  "If you forget the passphrase of your vault: open the app on the computer where you made this code, choose Vault, then “Forgot your passphrase?”.",
  "Type this code and the answers to your three questions. The code alone opens nothing.",
  "When you make a new code, this one is replaced.",
];
/** A draft for the owner's own mail program: the code and how to use it, no question, no answer, nothing about the files. */
export function mailLink(email: string, code: string): string {
  const to = encodeURIComponent(email.trim()).replace(/%40/g, "@");
  const body = [code, ...HOW_TO_USE].join("\r\n\r\n");
  return `mailto:${to}?subject=${encodeURIComponent("Recovery code for my vault")}&body=${encodeURIComponent(body)}`;
}

/** What a code from before still opens, together with the answers and an old copy of the files. */
export const OLD_CODE: Record<OldCode, string> = {
  none: "",
  current: "The old code does not work here any more. But with your answers and an old copy of the files, for example a backup, it still opens the vault as it is now, because the passphrase stayed the same. If somebody may know the old code, choose a new passphrase as well.",
  older: "The old code does not open the vault as it is now. Backups from before can still be opened with the old code and your answers.",
};
