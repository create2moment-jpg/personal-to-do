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
  ["Die Daten heute morgen prüfen", "Die Daten heute morgen prüfen @today"],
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

const on24Dec = (text: string) => compose(text, readSpoken(text, [text], new Date(2026, 11, 24)), new Set(), {});

it.each([
  ["Call Bob in 3 days", "Call Bob @in 3 days"],
  ["Call Bob in two weeks", "Call Bob @in 2 weeks"],
  ["Bob in drei Tagen anrufen", "Bob anrufen @in 3 days"],
  ["Bob in einer Woche anrufen", "Bob anrufen @in 1 weeks"],
  ["Call Bob next Monday", "Call Bob @next mon"],
  ["Bob nächsten Montag anrufen", "Bob anrufen @next mon"],
  ["Call Bob next week", "Call Bob @next week"],
  ["Bob nächste Woche anrufen", "Bob anrufen @next week"],
  ["Call Bob next week on Friday", "Call Bob @next fri"],
  ["Call Bob Friday next week", "Call Bob @next fri"],
  ["Book the room December 15", "Book the room @dec 15"],
  ["Book the room on December 15th 2027", "Book the room @dec 15 2027"],
  ["Book the room on the 15th of January", "Book the room @jan 15"],
  ["Den Raum am 15. Januar buchen", "Den Raum buchen @jan 15"],
  ["Den Bericht bis zum 3. März schicken", "Den Bericht schicken due:mar 3"],
  ["Send the report by December 31", "Send the report due:dec 31"],
  ["Pay the rent on the 5th.", "Pay the rent @2027-01-05"],
  ["Pay the rent on the 28th", "Pay the rent @2026-12-28"],
  ["Pay the rent on the 24th", "Pay the rent @2026-12-24"],
  ["Die Miete am 5. überweisen", "Die Miete überweisen @2027-01-05"],
  ["Die Miete bis zum 5.", "Die Miete due:2027-01-05"],
])("%s", (said, sent) => expect(on24Dec(said)).toBe(sent));

it("next week is said as its Monday; the next 31st passes over short months", () => {
  expect(read("Call Bob next week")[0]!.choices[0]!.label).toBe("Monday next week");
  expect(compose("Pay on the 31st", readSpoken("Pay on the 31st", ["Pay on the 31st"], new Date(2027, 1, 1)), new Set(), {})).toBe("Pay @2027-03-31");
});

it.each([
  "Plan the workshop for next week",
  "Send it by next week",
  "Meet on the 5th floor",
  "Every month on the 5th pay rent",
  "Read the December 15 release notes",
  "Notes from December 15",
  "Book it February 30",
  "Wir treffen uns am 5. Stock",
  "I slept twice in 3 days",
])("nothing read in: %s", (said) => expect(read(said)).toEqual([]));

// the chips say what is saved
it.each(["Tomorrow at 3 pm", "Morgen um 15 Uhr.", "on December 15", "Remind me tomorrow", "for 30 minutes"])("nothing to call it, so no chips: %s", (said) => expect(read(said)).toEqual([]));

it.each([
  ["Call Bob tomorrow in the morning", "Call Bob in the morning @tomorrow"],
  ["Call Bob in the morning", "Call Bob in the morning"],
  ["Call Bob tomorrow morning", "Call Bob tomorrow morning @tomorrow"],
  ["Call Bob at 14:00 in the afternoon", "Call Bob in the afternoon @14:00"],
  ["Bob morgens anrufen", "Bob morgens anrufen"],
  ["Call tomorrow morning at 9", "Call @tomorrow @09:00"],
  ["Call Bob at 9 in the evening", "Call Bob @21:00"],
])("a half of the day that is not used stays in the title: %s", (said, sent) => expect(line(said)).toBe(sent));

it("the time's chip removed: its half of the day stays too", () => {
  const readings = read("Call tomorrow morning at 9");
  const time = readings.find((r) => r.kind === "time")!;
  expect(compose("Call tomorrow morning at 9", readings.filter((r) => r !== time), new Set(), {})).toBe("Call tomorrow morning at 9 @tomorrow");
});

it.each([
  "Workshop from Monday to Tuesday",
  "Workshop Monday to Friday",
  "Workshop between Monday and Tuesday",
  "Workshop von Montag bis Freitag",
  "Workshop zwischen Montag und Mittwoch",
  "Workshop from today until Friday",
  "Workshop from December 15 to December 17",
  "Workshop vom 15. Januar bis 17. Januar",
  "Workshop from Monday through next Wednesday",
])("a span of days is no one date: %s", (said) => expect(read(said)).toEqual([]));

// handing a task over is said so; "with Sam" alone is only words
const PEOPLE = ["Sam Miller", "Ana"];
const handed = (said: string) => compose(said, readSpoken(said, [said], new Date(), PEOPLE), new Set(), {});

it.each([
  ["Draft the plan, hand this to Sam Miller", "Draft the plan with:Sam_Miller"],
  ["Draft the plan. Hand it to Sam tomorrow", "Draft the plan @tomorrow with:Sam"],
  ["Draft the plan, this is with Ana", "Draft the plan with:Ana"],
  ["Den Plan schreiben, das liegt bei Ana", "Den Plan schreiben with:Ana"],
  ["Draft the plan, delegate to Zed", "Draft the plan with:Zed"],
  ["Lunch with Sam", "Lunch with Sam"],
  ["Hand it to the client", "Hand it to the client"],
])("a person said aloud: %s", (said, sent) => expect(handed(said)).toBe(sent));

// "Understand" is given the handover as its token, which the rewrite keeps; the other words stay as they were said
it.each([
  ["Remind me tomorrow to draft the plan, hand this to Sam", "Remind me tomorrow to draft the plan with:Sam"],
  ["draft the plan tomorrow", "draft the plan tomorrow"],
])("only the handover is written as a token: %s", (said, sent) =>
  expect(compose(said, readSpoken(said, [said], new Date(), PEOPLE).filter((r) => r.kind === "with"), new Set(), {})).toBe(sent),
);
