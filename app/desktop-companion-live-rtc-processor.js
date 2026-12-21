"use strict";

// One 24 kHz mono graph, exactly the format of a Companion voice turn. The
// graph's only output is an RTC MediaStreamDestination, never a speaker.
class LiveAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    // Capture can overlap a handshake. Keep even that initial burst bounded.
    this.input = new Int16Array(sampleRate * 18);
    this.read = this.length = 0;
    this.port.onmessage = ({ data }) => {
      const block = new Int16Array(data);
      if (block.length + this.length > this.input.length) return this.port.postMessage("overflow");
      for (const sample of block)
        this.input[(this.read + this.length++) % this.input.length] = sample;
    };
    this.output = new Int16Array(sampleRate / 25);
    this.position = this.peak = this.tail = 0;
  }
  process(inputs, outputs) {
    const remote = inputs[0][0],
      local = outputs[0][0];
    for (let i = 0; i < local.length; i++) {
      if (this.length) {
        local[i] = this.input[this.read] / 32768;
        this.read = (this.read + 1) % this.input.length;
        this.length--;
      }
      const sample = Math.max(-32768, Math.min(32767, Math.round((remote?.[i] || 0) * 32768)));
      this.output[this.position++] = sample;
      this.peak = Math.max(this.peak, Math.abs(sample));
      if (this.position === this.output.length) {
        // Preserve inter-word pauses. Do not send idle silence to the host.
        if (this.peak > 48) this.tail = 45;
        if (this.tail > 0) {
          this.port.postMessage(this.output.buffer);
          this.tail--;
        }
        this.position = this.peak = 0;
      }
    }
    return true;
  }
}
registerProcessor("live-audio", LiveAudio);
