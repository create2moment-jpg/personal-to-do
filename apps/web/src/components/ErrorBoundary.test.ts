import { describe, expect, it } from "vitest";
import { isChunkError } from "./ErrorBoundary";

describe("error boundary", () => {
  it("tells a failed app file from a bug in a screen", () => {
    expect(isChunkError(new Error("Failed to fetch dynamically imported module: /assets/NotesView-abc.js"))).toBe(true);
    expect(isChunkError(new Error("Unable to preload CSS for /assets/NotesView-abc.css"))).toBe(true);
    expect(isChunkError(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(false);
  });
});
