import { beforeEach, describe, expect, it } from "vitest";
import cases from "../../../../tests/fixtures/blanks.json";
import { fillBlanks, isSecretName, lastValues, parseBlanks, rememberValues } from "./blanks";

describe("blanks", () => {
  it.each(cases)("$text", ({ text, names, values, filled }) => {
    expect(parseBlanks(text).map((b) => b.name)).toEqual(names);
    expect(fillBlanks(text, values as Record<string, string>)).toBe(filled);
  });

  it("knows names that sound secret", () => {
    for (const n of ["password", "DB_PASS", "apiKey", "token", "client.secret", "pin", "ssh-key", "PGPASSWORD"]) expect(isSecretName(n), n).toBe(true);
    for (const n of ["host", "user", "port", "spinner", "keyspace", "author", "env"]) expect(isSecretName(n), n).toBe(false);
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
