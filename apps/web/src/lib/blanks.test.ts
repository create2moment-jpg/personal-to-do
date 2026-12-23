import { beforeEach, describe, expect, it } from "vitest";
import cases from "../../../../tests/fixtures/blanks.json";
import { blankTarget, fillBlanks, isSecretName, lastValues, parseBlanks, rememberValues } from "./blanks";

describe("blanks", () => {
  it.each(cases)("$text", ({ text, names, values, filled }) => {
    expect(parseBlanks(text).map((b) => b.name)).toEqual(names);
    expect(fillBlanks(text, values as Record<string, string>)).toBe(filled);
  });

  it("knows names that sound secret", () => {
    for (const n of ["password", "DB_PASS", "apiKey", "token", "client.secret", "pin", "ssh-key", "PGPASSWORD"]) expect(isSecretName(n), n).toBe(true);
    for (const n of ["host", "user", "port", "spinner", "keyspace", "author", "env"]) expect(isSecretName(n), n).toBe(false);
  });

  it("takes the selection, or the paragraph at the cursor", () => {
    const pad = "one\n\nssh {{h}}\n -p {{p}}\n  \nlast";
    const at = pad.indexOf("-p");
    expect(blankTarget(pad, at, at)).toBe("ssh {{h}}\n -p {{p}}");
    expect(blankTarget(pad, pad.indexOf("ssh"), pad.indexOf("ssh"))).toBe("ssh {{h}}\n -p {{p}}");
    expect(blankTarget(pad, 4, 4)).toBe("");
    expect(blankTarget(pad, 0, 0)).toBe("one");
    expect(blankTarget(pad, pad.length, pad.length)).toBe("last");
    expect(blankTarget(pad, 5, 14)).toBe(pad.slice(5, 14));
  });

  describe("memory", () => {
    const store = new Map<string, string>();
    beforeEach(() => {
      store.clear();
      globalThis.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } as Storage;
    });
    it("keeps values per command, never secret ones and never the command", () => {
      rememberValues("ssh {{host}} {{password}}", { host: "box", password: "hunter2" });
      expect(lastValues("ssh {{host}} {{password}}")).toEqual({ host: "box" });
      expect(lastValues("ssh {{host}}")).toEqual({});
      const stored = [...store.values()].join();
      expect(stored).not.toContain("hunter2");
      expect(stored).not.toContain("ssh");
    });
  });
});
