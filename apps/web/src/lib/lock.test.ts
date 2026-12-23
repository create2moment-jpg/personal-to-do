import { afterEach, expect, it, vi } from "vitest";
import { api } from "./api";
import { lockedPicturesNote, picturesEncrypted } from "./lock";

const status = (running: boolean, encrypted: number, unlocked = true) => ({ configured: true, unlocked, seconds_left: 1, idle_minutes: 15, idle_choices: [], pictures_running: running, pictures_encrypted: encrypted });
afterEach(() => vi.restoreAllMocks());

it("says how many pictures stay readable, and nothing when there are none", () => {
  expect(lockedPicturesNote(0)).toBeUndefined();
  expect(lockedPicturesNote(undefined)).toBeUndefined();
  expect(lockedPicturesNote(1)).toBe("1 picture or file is also used in things that are not locked and stays readable.");
  expect(lockedPicturesNote(2)).toBe("2 pictures or files are also used in things that are not locked and stay readable.");
});

it("waits for the background work, and tells each result once", async () => {
  const ask = vi.spyOn(api, "lockStatus");
  ask.mockResolvedValueOnce(status(true, 0)).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(status(false, 3));
  expect(await picturesEncrypted(0, 0)).toBe(3);
  ask.mockResolvedValue(status(false, 3)); // the next unlock
  expect(await picturesEncrypted(3, 0)).toBe(0);
  ask.mockResolvedValue(status(true, 0, false)); // locked again before it was done
  expect(await picturesEncrypted(0, 0)).toBe(0);
});
