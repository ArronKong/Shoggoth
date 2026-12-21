// Runs at 16 or 24 kHz, with 20 ms frames. A short local pre-roll preserves quiet
// consonants. Idle audio never leaves this bounded buffer.
class CompanionVoiceProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.realtime = !!options?.processorOptions?.realtime;
    this.bargeIn = !!options?.processorOptions?.bargeIn;
    this.duplex = !!options?.processorOptions?.duplex;
    this.streaming = this.playing = false;
    this.samples = options?.processorOptions?.rate === 16000 ? 320 : 480;
    // A second, local-only input carries our own playback. Keep 320 ms at
    // 2 kHz to catch residual speaker loopback after browser AEC.
    this.reference = new Float32Array(640);
    this.write = this.sum = 0;
    this.mic = new Float32Array(40);
    this.enabled = true;
    this.noise = 0.003;
    this.drain = 0;
    this.reset();
    this.port.onmessage = ({ data } = {}) => {
      if (data === "playback" || data === "drained") {
        this.playing = data === "playback";
        return;
      }
      // A native Live session owns the input clock until both speakers
      // fall silent. Don't cut off a new utterance racing the idle event.
      if (data === "idle" && this.voiced >= 8) return;
      if (data === "discard") this.drain = 16;
      this.streaming = false;
      this.reference.fill(0);
      this.write = this.sum = 0;
      this.reset();
      this.enabled = data !== "pause";
    };
  }

  reset() {
    this.sum = 0;
    this.frame = new Int16Array(this.samples);
    this.pos = this.power = this.voiced = this.silence = this.sent = 0;
    this.frames = [];
    this.longestPause = 0;
  }

  endFrames() {
    if (this.voiced < 8) return 10;
    if (!this.realtime) return 45;
    // A short, uninterrupted request can end sooner. Preserve the longer
    // hangover on deliberate pauses, long dictation and full-duplex speech.
    if (this.duplex || this.voiced > 120 || this.longestPause >= 9) return 26;
    return this.voiced <= 65 && this.longestPause < 5 ? 16 : 21;
  }

  echo() {
    // Only suppress a strong waveform match. A different voice at the same
    // volume must still be able to interrupt. Never send the reference out.
    const stride = this.samples / this.mic.length;
    let energy = 0;
    for (let i = 0; i < this.mic.length; i++) {
      let sum = 0;
      for (let j = 0; j < stride; j++) sum += this.frame[i * stride + j];
      this.mic[i] = sum;
      energy += sum * sum;
    }
    if (!energy) return false;
    const ref = this.reference;
    for (let lag = 40; lag <= ref.length; lag++) {
      let power = 0,
        cross = 0,
        index = (this.write + ref.length - lag) % ref.length;
      for (let i = 0; i < this.mic.length; i++) {
        const sample = ref[index++];
        if (index === ref.length) index = 0;
        power += sample * sample;
        cross += this.mic[i] * sample;
      }
      if (power > 0.0001 && cross * cross > 0.81 * power * energy) return true;
    }
    return false;
  }

  flush(type) {
    const pcm = new Int16Array(this.frames.length * this.samples);
    this.frames.forEach((frame, i) => {
      pcm.set(frame, i * this.samples);
    });
    this.sent += this.frames.length;
    this.frames = [];
    this.port.postMessage({ type, pcm: new Uint8Array(pcm.buffer), quietMs: this.silence * 20 }, [
      pcm.buffer,
    ]);
  }

  consume() {
    let rms = Math.sqrt(this.power / this.frame.length);
    if (this.playing && rms > 0.006 && this.echo()) {
      this.frame.fill(0);
      rms = 0;
    }
    // Echo cancellation is requested on the input track. Require sustained
    // energy above the room noise for cut-in, never a single playback peak.
    const threshold = this.playing && !this.duplex ? 0.019 : 0.009;
    const loud = rms > Math.max(threshold, Math.min(0.045, this.noise * 3));
    if (this.drain) {
      // Require a fresh pause after a mid-sentence disconnect. Keep neither
      // pre-roll nor the interrupted audio in the next turn.
      this.drain = loud ? 16 : this.drain - 1;
      this.reset();
      return;
    }
    this.frames.push(this.frame);
    if (!this.voiced && !loud) {
      this.noise = 0.98 * this.noise + 0.02 * rms;
      if (!this.streaming && this.frames.length > 15) this.frames.shift();
    } else if (loud) {
      this.longestPause = Math.max(this.longestPause, this.silence);
      this.silence = 0;
      if (++this.voiced === 8) {
        this.streaming = this.duplex;
        this.port.postMessage({ type: "speaking" });
      }
    } else if (++this.silence >= this.endFrames()) {
      if (this.voiced < 8) {
        if (this.streaming) this.flush("chunk");
        this.reset();
        return;
      }
      this.enabled = this.bargeIn;
      this.flush("turn");
      this.reset();
      return;
    }
    if (this.sent + this.frames.length >= 3000) {
      // Never auto-submit a partial instruction on a time limit.
      this.enabled = false;
      this.reset();
      this.port.postMessage({ type: "tooLong" });
      return;
    }
    if ((this.streaming || (this.realtime && this.voiced >= 8)) && this.frames.length >= 2)
      this.flush("chunk");
    this.pos = this.power = 0;
    this.frame = new Int16Array(this.samples);
  }

  process(inputs) {
    const samples = inputs[0]?.[0];
    if (!samples || !this.enabled) return true;
    const output = inputs[1]?.[0],
      stride = this.samples / this.mic.length;
    for (let i = 0; i < samples.length && this.enabled; i++) {
      const sample = Math.max(-1, Math.min(1, samples[i]));
      this.power += sample * sample;
      this.frame[this.pos++] = sample * 32767;
      this.sum += output?.[i] || 0;
      if (this.pos % stride === 0) {
        this.reference[this.write++] = this.sum / stride;
        if (this.write === this.reference.length) this.write = 0;
        this.sum = 0;
      }
      if (this.pos === this.frame.length) this.consume();
    }
    return true;
  }
}
registerProcessor("companion-voice", CompanionVoiceProcessor);
