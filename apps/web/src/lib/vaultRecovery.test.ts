import { describe, expect, it } from "vitest";
import { answerProblem, mailLink, questionProblem, sameAnswer, setupReady } from "./vaultRecovery";

const Q = ["What did the old boat smell of?", "Which sentence helped me in May?", "What did I never tell the baker?"];
const A = ["Of tar and wet oranges", "One more lamp, then sleep", "That his rolls were too salty"];

describe("answers", () => {
  it("compares as the server does: only letters and digits, no case, no accents", () => {
    expect(sameAnswer("Öl, und  Straße!", "ol und STRASSE")).toBe(true);
    expect(sameAnswer("tar", "tars")).toBe(false);
  });
  it("says while typing what would be refused", () => {
    const with0 = (a: string) => answerProblem(0, Q, [a, A[1]!, A[2]!]);
    expect(with0("")).toBe("");
    expect(with0(A[0]!)).toBe("");
    expect(with0("a-b.c")).toMatch(/At least 4/);
    expect(with0("1987")).toMatch(/Only a number/);
    expect(with0("19870412")).toBe("");
    expect(with0("Old Boat")).toMatch(/in one of the questions/);
    expect(with0(A[1]!.toUpperCase())).toMatch(/same as another/);
    expect(with0("then sleep")).toMatch(/part of another/);
    expect(questionProblem(1, [Q[0]!, `${Q[0]} `, Q[2]!])).toMatch(/same/);
    expect(setupReady(Q, A)).toBe(true);
    expect(setupReady(Q, [A[0]!, A[1]!, ""])).toBe(false);
  });
});

describe("the mail draft", () => {
  it("goes to the typed address and cannot be given other fields by it", () => {
    const url = mailLink("sam+x&bcc=eve@mail.example?cc=y", "7K2QD-AAAAA");
    expect(url.startsWith("mailto:sam%2Bx%26bcc%3Deve@mail.example%3Fcc%3Dy?subject=")).toBe(true);
    expect([...new URL(url).searchParams.keys()]).toEqual(["subject", "body"]);
    expect(new URL(url).searchParams.get("body")).toContain("7K2QD-AAAAA");
  });
});
