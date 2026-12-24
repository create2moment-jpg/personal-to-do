import { expect, it } from "vitest";
import { compose, readSpoken } from "./spokenDates";

const read = (text: string, spoken = text) => readSpoken(text, [spoken]);
const line = (text: string, chosen: Record<string, string> = {}) => compose(text, read(text), new Set(), chosen);
const asks = (text: string) => read(text).find((r) => r.kind === "time")?.choices.map((c) => c.label);

it.each([
  ["Call Bob today", "Call Bob @today"],
  ["Call Bob tomorrow.", "Call Bob @tomorrow"],
  ["Call Bob the day after tomorrow", "Call Bob @in 2 days"],
  ["Heute die Daten prüfen", "Die Daten prüfen @today"],
  ["Morgen die Daten prüfen", "Die Daten prüfen @tomorrow"],
  ["Übermorgen die Daten prüfen", "Die Daten prüfen @in 2 days"],
  ["Die Daten heute morgen prüfen", "Die Daten prüfen @today"],
  ["Send the report on Friday", "Send the report @fri"],
  ["Send the report next Monday", "Send the report @next mon"],
  ["Den Bericht am Donnerstag schicken", "Den Bericht schicken @thu"],
  ["Ask Sam about the radar labels by Friday.", "Ask Sam about the radar labels due:fri"],
  ["Den Bericht bis Freitag schicken", "Den Bericht schicken due:fri"],
  ["Standup at 3pm", "Standup @15:00"],
  ["Standup at 3:30 p.m. tomorrow", "Standup @tomorrow @15:30"],
  ["Treffen um 14:30", "Treffen @14:30"],
  ["Treffen um 14.30 Uhr.", "Treffen @14:30"],
  ["Treffen um vierzehn Uhr dreißig", "Treffen @14:30"],
  ["Lunch at noon", "Lunch @12:00"],
  ["Call at nine in the morning", "Call @09:00"],
  ["Call tomorrow morning at 9", "Call @tomorrow @09:00"],
  ["Morgen um halb vier nachmittags anrufen", "Anrufen @tomorrow @15:30"],
  ["Deep work for 30 minutes", "Deep work ~30m"],
  ["Deep work for two hours", "Deep work ~120m"],
  ["Lesen für eine halbe Stunde", "Lesen ~30m"],
  ["Remind me to prepare the one-on-one with Priya tomorrow.", "Prepare the one-on-one with Priya @tomorrow"],
  ["Remind me tomorrow to call Bob", "Call Bob @tomorrow"],
  ["Bitte erinnere mich morgen daran, die Auswertung mit Anna zu besprechen.", "Die Auswertung mit Anna zu besprechen @tomorrow"],
])("%s", (said, sent) => expect(line(said)).toBe(sent));

it("which half of the day is asked, never guessed", () => {
  expect(asks("Call at three")).toEqual(["15:00", "03:00"]);
  expect(asks("Call at three thirty")).toEqual(["15:30", "03:30"]);
  expect(asks("Call at 3 30.")).toEqual(["15:30", "03:30"]); // as the engine writes it
  expect(asks("Call at 3.30.")).toEqual(["15:30", "03:30"]);
  expect(asks("Anrufen um halb vier")).toEqual(["15:30", "03:30"]);
  expect(asks("Anrufen um Viertel vor neun")).toEqual(["08:45", "20:45"]);
  expect(asks("Call at quarter past ten")).toEqual(["10:15", "22:15"]);
  // not chosen: the words stay where they are and no time is set
  expect(line("Call Bob tomorrow at three")).toBe("Call Bob at three @tomorrow");
  const [time] = read("Call Bob at three");
  expect(line("Call Bob at three", { [time!.id]: "@15:00" })).toBe("Call Bob @15:00");
});

it("two days said: both are offered", () => {
  const [day] = read("Today or tomorrow call Bob");
  expect(day!.choices.map((c) => c.label)).toEqual(["Today", "Tomorrow"]);
  expect(line("Today or tomorrow call Bob")).toBe("Today or tomorrow call Bob");
});

it.each([
  "Look at 3 options",
  "At one point we stopped",
  "Um 3 Prozent besser",
  "Read the Friday report",
  "Notes from last Friday",
  "Check Friday's numbers",
  "Am Morgen lüften",
  "Guten Morgen sagen",
  "Wait for 2 days",
  "Um 14 Uhr fünfundzwanzig",
  "At three fifty we saw it",
  "note: call Bob tomorrow",
])("nothing read in: %s", (said) => expect(read(said)).toEqual([]));

it("only what was said is read, and typed syntax wins", () => {
  expect(readSpoken("Call Bob tomorrow", [])).toEqual([]);
  expect(readSpoken("tomorrow call Bob", ["call Bob"])).toEqual([]);
  expect(read("Call Bob tomorrow @fri")).toEqual([]);
  expect(compose("Call Bob tomorrow", read("Call Bob tomorrow"), new Set(["day:tomorrow"]), {})).toBe("Call Bob tomorrow");
});
