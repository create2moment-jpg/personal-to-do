import { describe, expect, it } from "vitest";
import { parseSettingsFile, SETTINGS_FORMAT } from "./settingsIO";

const file = (prefs: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ format: SETTINGS_FORMAT, version: 1, exportedAt: "2026-12-12T00:00:00Z", prefs, ...extra });

describe("settings file import", () => {
  it("rejects what is not a settings file", () => {
    expect(parseSettingsFile("nope").ok).toBe(false);
    expect(parseSettingsFile("{}").ok).toBe(false);
    expect(parseSettingsFile(file({}, { format: "other" })).ok).toBe(false);
    expect(parseSettingsFile(file({}, { version: 9 })).ok).toBe(false);
    expect(parseSettingsFile(file({})).ok).toBe(false);
  });
  it("sanitises every section before anything would be written", () => {
    const r = parseSettingsFile(file({ appearance: { theme: "dark", accent: "bad", sidebar: "hover" }, zoom: 117, nav: { order: ["week", "zzz"], hidden: [] }, week: { density: "compact", weekend: "x" }, focus: true, pinned: "yes" }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(JSON.parse(r.writes["ppos.appearance"]!)).toMatchObject({ theme: "dark", accent: "indigo", sidebar: "hover" });
    expect(r.writes["ppos.zoom"]).toBe("110");
    expect(JSON.parse(r.writes["ppos.nav.v1"]!)).toEqual({ order: ["week"], hidden: [] });
    expect(JSON.parse(r.writes["ppos.week.prefs.v1"]!)).toMatchObject({ density: "compact", weekend: "auto" });
    expect(r.writes["ppos.week.focus.v1"]).toBe("1");
    expect(r.writes["ppos.sidebar.pinned"]).toBeUndefined(); // not a boolean: ignored
  });
  it("ignores unknown keys and malformed sections", () => {
    const r = parseSettingsFile(file({ appearance: "x", gadgets: { order: "no" }, secret: { a: 1 }, reminders: { enabled: true, meetingLead: 7 } }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Object.keys(r.writes)).toEqual(["ppos.reminders.v1"]);
    expect(JSON.parse(r.writes["ppos.reminders.v1"]!).meetingLead).toBe(5);
  });
});
