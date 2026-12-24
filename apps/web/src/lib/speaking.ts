/** Speaking instead of typing (B-141): recording in the browser, words from this computer's server.
 *  The sound is held in memory only. The browser's own speech recognition is never used: it may send
 *  the sound to a company's servers. */

export const MAX_SECONDS = 120;
export const MIN_SECONDS = 0.4; // shorter is a key pressed by the way
const RATE = 16_000;

/** The key it comes with, as text (the one in use: keyLabel("app.speak")). */
export const HOLD_KEYS = "Ctrl+Shift+Space";
/** Letting go of the held key, or of one of its modifiers, ends a recording. */
export const endsHold = (e: KeyboardEvent, code: string) => e.code === code || e.key === "Shift" || e.key === "Control" || e.key === "Meta" || e.key === "Alt";

/** One channel of samples as a 16-bit WAV. */
export function encodeWav(samples: Float32Array, rate = RATE): Blob {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const word = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  word(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  word(8, "WAVE");
  word(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // one channel
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  word(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, s)) * 0x7fff), true));
  return new Blob([view], { type: "audio/wav" });
}

/** Whatever the browser recorded, as 16 kHz mono WAV: the one kind the speech program is given. */
export async function toWav(recorded: Blob, most = MAX_SECONDS): Promise<Blob> {
  const context = new AudioContext();
  try {
    const audio = await context.decodeAudioData(await recorded.arrayBuffer());
    const seconds = Math.min(audio.duration, most);
    const off = new OfflineAudioContext(1, Math.max(1, Math.floor(seconds * RATE)), RATE);
    const source = off.createBufferSource();
    source.buffer = audio;
    source.connect(off.destination);
    source.start();
    return encodeWav((await off.startRendering()).getChannelData(0));
  } finally {
    void context.close();
  }
}

/** The heard words, with the space that typing them after `before` would have. */
export function spaced(before: string, heard: string): string {
  return before && !/[\s([{„“"'/-]$/.test(before) && !/^[.,;:!?)\]}]/.test(heard) ? ` ${heard}` : heard;
}

/** The one recording or proposal that Escape ends. Listening starts with the module, so that it comes
 *  before any dialog's own Escape. */
let escape: ((target: EventTarget | null) => boolean) | null = null;
export const onEscape = (fn: (target: EventTarget | null) => boolean) => {
  escape = fn;
  return () => {
    if (escape === fn) escape = null;
  };
};
if (typeof window !== "undefined")
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || !escape?.(e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
