import { describe, expect, it } from "vitest";
import { commandHint, commandPhrases, findTask, parseCommand, type When } from "./commands";

const FRI = "2026-11-27"; // Friday 27 Nov 2026
// The server answers these (see tests/unit/test_dategrammar.py); here a stub stands in for it.
const answers: Record<string, When> = {
  monday: { day: "2026-11-30", start: null },
  "next mon": { day: "2026-11-30", start: null },
  "dec 15": { day: "2026-12-15", start: null },
  "in 3 days": { day: "2026-11-30", start: null },
  "9:30 tomorrow": { day: "2026-11-28", start: "09:30" },
  "2pm fri": { day: "2026-12-04", start: "14:00" },
  "at 3pm": { day: null, start: "15:00" },
};
const when = (p: string) => answers[p] ?? null;
const tasks = [
  { id: "1", title: "Write the ADR", status: "planned" },
  { id: "2", title: "Review PR #482", status: "in_progress" },
  { id: "3", title: "Write the ADR draft", status: "done" },
];

describe("commands", () => {
  it("asks the shared date grammar for the phrase after to/for/on or after the task name", () => {
    expect(commandPhrases("move review to next mon")).toEqual(["next mon"]);
    expect(commandPhrases("move Reply to Ana to dec 15")).toEqual(["dec 15"]);
    expect(commandPhrases("timebox review 2pm fri")).toEqual(["fri", "2pm fri"]);
    expect(commandPhrases("done review")).toEqual([]);
  });

  it("finds open tasks only, best match first", () => {
    expect(findTask("write", tasks)?.id).toBe("1");
    expect(findTask("pr #482", tasks)?.id).toBe("2");
    expect(findTask("x", tasks)).toBeNull();
  });

  it("parses actions", () => {
    expect(parseCommand("done write the adr", tasks, FRI)).toMatchObject({ kind: "done", task: { id: "1" } });
    expect(parseCommand("move review to monday", tasks, FRI, [], when)).toMatchObject({ kind: "move", day: "2026-11-30", label: "Move “Review PR #482” to Mon 30 Nov" });
    expect(parseCommand("move review to dec 15", tasks, FRI, [], when)).toMatchObject({ kind: "move", day: "2026-12-15" });
    expect(parseCommand("move review to next mon", tasks, FRI, [], when)).toMatchObject({ kind: "move", day: "2026-11-30" });
    expect(parseCommand("move review to someday", tasks, FRI, [], when)).toBeNull();
    expect(parseCommand("move review to 2pm fri", tasks, FRI, [], when)).toMatchObject({ kind: "timebox", day: "2026-12-04", start: "14:00" });
    expect(parseCommand("timebox Review 2pm fri", tasks, FRI, [], when)).toMatchObject({ kind: "timebox", day: "2026-12-04", start: "14:00" });
    expect(parseCommand("timebox Review at 3pm", tasks, FRI, [], when)).toMatchObject({ kind: "timebox", day: FRI, start: "15:00" });
    expect(parseCommand("timebox Review 9:30 tomorrow", tasks, FRI, [], when)).toMatchObject({ kind: "timebox", start: "09:30", day: "2026-11-28" });
    expect(parseCommand("new note Retro ideas", tasks, FRI)).toMatchObject({ kind: "note", title: "Retro ideas" });
    expect(parseCommand("board Q1 plan", tasks, FRI)).toMatchObject({ kind: "board", title: "Q1 plan" });
    expect(parseCommand("call with Priya 20m #hiring", tasks, FRI)).toMatchObject({ kind: "call", line: "call: Priya 20m #hiring" });
    expect(parseCommand("add Book flights @fri", tasks, FRI)).toMatchObject({ kind: "capture", line: "Book flights @fri" });
    expect(parseCommand("done nothing like this", tasks, FRI)).toBeNull();
    expect(parseCommand("hybrid retrieval", tasks, FRI)).toBeNull(); // plain search
  });
});

describe("due command and hints", () => {
  const eod: Record<string, When> = { ...answers, fri: { day: "2026-12-04", start: null }, eod: { day: FRI, start: null, deadline: true } };
  const w = (p: string) => eod[p] ?? null;
  it("has an explicit due verb that takes any day from the shared grammar", () => {
    expect(commandPhrases("due review fri")).toEqual(["fri"]);
    expect(parseCommand("due review fri", tasks, FRI, [], w)).toMatchObject({ kind: "due", task: { id: "2" }, day: "2026-12-04" });
    expect(parseCommand("deadline write the adr by dec 15", tasks, FRI, [], w)).toMatchObject({ kind: "due", day: "2026-12-15" });
    expect(parseCommand("move review to eod", tasks, FRI, [], w)).toMatchObject({ kind: "due", day: FRI });
    expect(parseCommand("due review 9:30 tomorrow", tasks, FRI, [], w)).toBeNull(); // a time is not a deadline day
  });
  it("says why a command did nothing", () => {
    expect(commandHint("move review to tonight", tasks, w)).toMatch(/“tonight” is not a day/);
    expect(commandHint("move nothing here to fri", tasks, w)).toMatch(/No open task matches/);
    expect(commandHint("due review someday", tasks, w)).toMatch(/could not read a day/);
    expect(commandHint("move review to fri", tasks, w)).toBeNull();
    expect(commandHint("hybrid retrieval", tasks, w)).toBeNull();
  });
});

describe("clear due and the 1000-task cap", () => {
  it("clears a deadline", () => {
    expect(parseCommand("clear due review", tasks, FRI)).toMatchObject({ kind: "cleardue", task: { id: "2" } });
    expect(parseCommand("remove deadline of write the adr", tasks, FRI)).toMatchObject({ kind: "cleardue", task: { id: "1" } });
    expect(parseCommand("clear due nothing here", tasks, FRI)).toBeNull();
    expect(commandHint("clear due nothing here", tasks)).toMatch(/No open task matches/);
  });
  it("labels what a deadline does to the plan", () => {
    const w = (p: string) => (p === "fri" ? { day: "2026-12-04", start: null } : p === "eod" ? { day: FRI, start: null, deadline: true } : null);
    expect(parseCommand("due review fri", tasks, FRI, [], w)!.label).toMatch(/brought forward to that day if planned later/);
    expect(parseCommand("move review to eod", tasks, FRI, [], w)!.label).toMatch(/planned for today if not planned yet/);
  });
  it("says so when the list was cut at the cap instead of claiming there is no such task", () => {
    expect(commandHint("done zzz", tasks, () => null, true)).toBeNull(); // only due/move/clear hint
    expect(commandHint("move zzz to fri", tasks, () => ({ day: "2026-12-04", start: null }), true)).toMatch(/newest 1000 open tasks/);
  });
});

describe("checklist command", () => {
  it("finds a checklist by name", () => {
    const lists = [{ id: "c1", name: "Release checklist" }];
    expect(parseCommand("checklist release", [], "2026-11-27", lists)).toMatchObject({ kind: "checklist", id: "c1" });
    expect(parseCommand("checklist nothing", [], "2026-11-27", lists)).toBeNull();
  });
});
