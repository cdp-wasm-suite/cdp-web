// AudioWorkletProcessor behind File ▸ New recording (ui/recorder.js). It sits on
// the microphone's MediaStreamSource and does two jobs:
//   - always: report each channel's peak level about 30 times a second, so the
//     dialog's meter moves before (and while) anything is recorded;
//   - while armed: copy the incoming audio out in ~4096-frame planar chunks,
//     transferred (not copied) to the main thread, which stitches them into the
//     take. Raw PCM rather than MediaRecorder, so the take is lossless and needs
//     no codec decode on the way into a Source.
// It writes nothing to its output: it's connected to the destination only so
// every browser keeps pulling it, and the monitor stays silent (no feedback).

const CHUNK = 4096;

class CDPRecorderTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.bufs = null;       // Float32Array per channel, CHUNK frames
    this.fill = 0;
    this.levelEvery = Math.max(128, Math.round(sampleRate / 30));
    this.levelCount = 0;
    this.peaks = [];
    this.port.onmessage = (e) => {
      const cmd = e.data?.cmd;
      if (cmd === 'start') { this.recording = true; this.bufs = null; this.fill = 0; }
      else if (cmd === 'stop') { this.flush(); this.recording = false; this.port.postMessage({ t: 'stopped' }); }
    };
  }

  flush() {
    if (!this.bufs || !this.fill) return;
    const ch = this.bufs.map((b) => b.slice(0, this.fill));
    this.port.postMessage({ t: 'data', ch }, ch.map((c) => c.buffer));
    this.bufs = null;
    this.fill = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length) return true;
    const nch = input.length, n = input[0].length;

    for (let c = 0; c < nch; c++) {
      const x = input[c];
      let p = this.peaks[c] || 0;
      for (let i = 0; i < n; i++) { const a = x[i] < 0 ? -x[i] : x[i]; if (a > p) p = a; }
      this.peaks[c] = p;
    }
    this.levelCount += n;
    if (this.levelCount >= this.levelEvery) {
      this.port.postMessage({ t: 'level', peaks: this.peaks.slice(0, nch) });
      this.peaks = [];
      this.levelCount = 0;
    }

    if (this.recording) {
      let off = 0;
      while (off < n) {
        if (!this.bufs || this.bufs.length !== nch) {
          this.flush();
          this.bufs = Array.from({ length: nch }, () => new Float32Array(CHUNK));
          this.fill = 0;
        }
        const take = Math.min(n - off, CHUNK - this.fill);
        for (let c = 0; c < nch; c++) this.bufs[c].set(input[c].subarray(off, off + take), this.fill);
        this.fill += take;
        off += take;
        if (this.fill === CHUNK) this.flush();
      }
    }
    return true;
  }
}

registerProcessor('cdp-recorder-tap', CDPRecorderTap);
