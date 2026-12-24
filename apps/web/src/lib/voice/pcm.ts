/** The samples of a running recording. Only an extra: without it the whole sound is sent after Stop, as before. */

export interface Tap {
  rate: number;
  /** Resolves when everything heard so far has been handed over. */
  flush: () => Promise<void>;
  close: () => void;
}

const within = <T>(ms: number, work: Promise<T>) => Promise.race([work, new Promise<never>((_, no) => setTimeout(() => no(new Error("too slow")), ms))]);

export async function tapSound(stream: MediaStream, onBlock: (samples: Float32Array) => void): Promise<Tap | null> {
  if (typeof AudioContext === "undefined" || typeof AudioWorkletNode === "undefined") return null;
  let context: AudioContext | undefined;
  try {
    context = new AudioContext();
    await within(2000, context.audioWorklet.addModule("/pcm-tap.js"));
    await within(1000, context.resume());
    const node = new AudioWorkletNode(context, "pcm-tap", { numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
    let flushed = () => {};
    node.port.onmessage = (e: MessageEvent<Float32Array | null>) => (e.data ? onBlock(e.data) : flushed());
    context.createMediaStreamSource(stream).connect(node);
    const made = context;
    return {
      rate: made.sampleRate,
      flush: () =>
        within(
          1000,
          new Promise<void>((done) => {
            flushed = done;
            node.port.postMessage(null);
          }),
        ).catch(() => undefined),
      close: () => void made.close().catch(() => undefined),
    };
  } catch {
    void context?.close().catch(() => undefined);
    return null;
  }
}
