import { describe, expect, it } from "vitest";
import { encodeWav, spaced } from "./speaking";

describe("speaking", () => {
  it("spaces the words as typing would", () => {
    expect(spaced("Hello", "world")).toBe(" world");
    expect(spaced("Hello ", "world")).toBe("world");
    expect(spaced("", "World")).toBe("World");
    expect(spaced("(", "see above")).toBe("see above");
    expect(spaced("done", ", and more")).toBe(", and more");
  });
  it("writes a 16 kHz mono WAV", async () => {
    const blob = encodeWav(new Float32Array([0, 1, -1, 2]));
    const view = new DataView(await blob.arrayBuffer());
    expect(view.byteLength).toBe(52);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getInt16(46, true)).toBe(32767);
    expect(view.getInt16(50, true)).toBe(32767); // clipped, not wrapped
  });
});
