import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loginHelp, placeOf, SYNC_WARNINGS } from "./vaultSync";

describe("placeOf", () => {
  it("knows ssh, https and folders, and gives the command that tries the login", () => {
    expect(placeOf("git@git.example:me/vault.git")).toEqual({ kind: "ssh", ssh: "ssh -T git@git.example", host: "git.example" });
    expect(placeOf("ssh://git@git.example:2222/me/vault.git")).toEqual({ kind: "ssh", ssh: "ssh -T -p 2222 git@git.example", host: "git.example" });
    expect(placeOf("https://git.example/me/vault.git")).toMatchObject({ kind: "https", host: "git.example" });
    expect(placeOf("/mnt/usb/vault.git").kind).toBe("folder");
  });
  it("never puts anything into a command that a terminal could run", () => {
    for (const bad of ["git@a;rm x:me/v", "$(x)@h:me/v", "-oProxyCommand=x:y", "git@-oX:y", "a b:c"]) expect(placeOf(bad).ssh, bad).toBe("");
  });
});

describe("loginHelp", () => {
  it("tells ssh and https apart", () => {
    const ssh = loginHelp("no_access", placeOf("git@git.example:me/v.git")).map((s) => s.command);
    expect(ssh).toContain("ssh-keygen -t ed25519");
    expect(ssh).toContain("ssh -T git@git.example");
    expect(loginHelp("no_access", placeOf("https://git.example/me/v.git"))[0]!.text).toMatch(/access token/);
  });
  it("a new server: compare the fingerprint, and stop when it has changed", () => {
    expect(loginHelp("host_key", placeOf("git@git.example:me/v.git")).map((s) => s.text).join(" ")).toMatch(/Compare it with the one git\.example publishes.*has changed, stop/);
  });
});

it("the warnings are the ones of the server", () => {
  const rules = readFileSync(new URL("../../../../packages/ppos/domain/vault_sync.py", import.meta.url), "utf8").replace(/"\s*\n\s*"/g, "");
  for (const w of SYNC_WARNINGS) expect(rules).toContain(w);
});
