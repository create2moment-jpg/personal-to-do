// Hands the microphone's samples to the page, for the cuts of a voice note (lib/voice/pcm.ts). Kept in no file.
class PcmTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(2048);
    this.at = 0;
    this.port.onmessage = () => {
      this.send();
      this.port.postMessage(null); // everything before this has been sent
    };
  }
  send() {
    if (this.at) this.port.postMessage(this.block.slice(0, this.at));
    this.at = 0;
  }
  process(inputs) {
    const sound = inputs[0]?.[0];
    if (sound) {
      for (let i = 0; i < sound.length; i++) {
        this.block[this.at++] = sound[i];
        if (this.at === this.block.length) this.send();
      }
    }
    return true;
  }
}
registerProcessor("pcm-tap", PcmTap);
