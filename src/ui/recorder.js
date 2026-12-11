// File ▸ New recording: a GEM dialog that records from a microphone (or any
// audio input the browser offers) into a new Source window.
//
// Pick an input and mono/stereo, watch the level meter, press Record, press
// Stop, audition the take, then Create source. The audio is captured as raw
// PCM by an AudioWorklet tap (dsp/recorder-processor.js) on a context of its
// own, so it never touches the app's shared playback context, and is encoded
// as a float WAV — the same bytes a dropped file would become.
//
// The recording context asks for the session rate, so a take normally lands at
// the rate the rest of the patch runs at. Where the browser can't feed a
// microphone into a context at a different rate (Firefox), it falls back to
// the device's own rate and the Source's ⓘ readout offers to resample.
import { el, escCloses, gemSelect, drawWave } from './ui.js';
import { encodeWav } from 'cdp-wasm';

const PROCESSOR_URL = new URL('../dsp/recorder-processor.js', import.meta.url);
// A float stereo take at 48 kHz is ~23 MB a minute, held in memory and then
// in the audio store, so long takes are capped.
export const MAX_RECORD_SECONDS = 300;
const METER_FLOOR_DB = -60;
const PEAK_HOLD_MS = 1500;

// Whether this page can record at all: getUserMedia needs a secure context, and
// the capture runs in an AudioWorklet.
export function recordingSupported() {
  return typeof window !== 'undefined' && window.isSecureContext !== false
    && !!navigator.mediaDevices?.getUserMedia && typeof AudioWorkletNode !== 'undefined';
}

const pad2 = (n) => String(n).padStart(2, '0');
const fmtTime = (s) => `${Math.floor(s / 60)}:${pad2(Math.floor(s % 60))}.${Math.floor((s * 10) % 10)}`;
const defaultName = () => {
  const d = new Date();
  return `recording-${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
};
const toDb = (a) => (a > 0 ? 20 * Math.log10(a) : -Infinity);
const cssVar = (name, fallback) => getComputedStyle(document.body).getPropertyValue(name).trim() || fallback;

// Opens the dialog. `sampleRate` is the session rate to ask for; `makeTransport`
// is the patcher's Play/Loop factory (so preview shares the app's one voice);
// `onCreate(wavBytes, name)` adds the Source. Resolves when the dialog closes.
export function openRecorderDialog({ sampleRate, makeTransport, onCreate, onError = () => {} }) {
  return new Promise((resolve) => {
    let ctx = null, stream = null, srcNode = null, tap = null, moduleCtx = null;
    let state = 'idle';            // idle | recording | stopping | recorded
    let chunks = [];               // [[Float32Array per channel], ...]
    let frames = 0;
    let wav = null;
    let bins = [];                 // live-waveform envelope: peak per bin
    let binFill = 0, binPeak = 0;
    const BIN = 512;
    let closed = false;
    let raf = 0;
    const levels = [];             // per channel { peak, hold, holdAt, clip }

    // ---- DOM ---------------------------------------------------------------
    const card = el('div', { class: 'gem-dialog rec-dialog' });
    card.setAttribute('popover', 'manual');
    const devSlot = el('span', { class: 'rec-dev' });
    const chanSel = el('select', {},
      el('option', { value: '1', textContent: 'Mono' }),
      el('option', { value: '2', textContent: 'Stereo' }));
    const meter = el('canvas', { class: 'rec-meter', title: 'Input level (peak, dBFS). The red box latches when the input clips — click to reset.' });
    const meterDb = el('span', { class: 'rec-db', textContent: '-∞ dB' });
    const wave = el('canvas', { class: 'rec-wave' });
    const timeEl = el('span', { class: 'rec-time', textContent: fmtTime(0) });
    const status = el('div', { class: 'rec-status muted', textContent: 'Asking for microphone access…' });
    const nameIn = el('input', { type: 'text', value: defaultName(), style: 'flex:1;min-width:0' });
    const recBtn = el('button', { type: 'button', class: 'rec-btn', disabled: true },
      el('span', { class: 'rec-dot', textContent: '●' }), el('span', { class: 'rec-lbl', textContent: ' Record' }));
    const transport = makeTransport(() => wav);
    const cancelBtn = el('button', { type: 'button', class: 'secondary', textContent: 'Cancel' });
    const createBtn = el('button', { type: 'button', class: 'ok', textContent: 'Create source', disabled: true });

    const row = (label, ...kids) => el('div', { class: 'rec-row' }, el('span', { class: 'rec-k', textContent: label }), ...kids);
    card.append(
      el('div', { class: 'gem-dialog-inner' },
        el('div', { class: 'gem-dialog-icon', textContent: '●' }),
        el('div', { class: 'gem-dialog-msg', style: 'flex:1;min-width:0' },
          el('div', { html: 'New recording' }),
          row('Input', devSlot),
          row('Channels', chanSel),
          row('Level', el('div', { class: 'rec-meterwrap' }, meter, meterDb)),
          wave,
          el('div', { class: 'rec-transport' }, recBtn, timeEl, transport.wrap),
          row('Name', nameIn),
          status)),
      el('div', { class: 'gem-dialog-btns' }, cancelBtn, createBtn));
    document.body.appendChild(card);
    card.showPopover();
    const chanGs = gemSelect(chanSel);

    // The input <select> is rebuilt whenever the device list changes, and
    // gemSelect builds its menu once, so the old skin is dropped with it.
    let devSel = null, devGs = null;
    const dropDevSelect = () => {
      devGs?.trigger.popoverTargetElement?.remove();
      devGs?.trigger.remove();
      devSel?.remove();
      devSel = devGs = null;
    };
    const setStatus = (text, warn = false) => { status.textContent = text; status.classList.toggle('sr-warn', warn); };

    // ---- input -------------------------------------------------------------
    const stopStream = () => {
      try { srcNode?.disconnect(); } catch { /* already gone */ }
      srcNode = null;
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
    };
    async function ensureContext(fallback = false) {
      if (ctx && !fallback) return ctx;
      if (ctx) { try { await ctx.close(); } catch { /* closed */ } ctx = null; tap = null; }
      const AC = window.AudioContext || window.webkitAudioContext;
      ctx = fallback ? new AC() : (() => { try { return new AC({ sampleRate }); } catch { return new AC(); } })();
      return ctx;
    }
    async function ensureTap() {
      if (tap) return tap;
      if (moduleCtx !== ctx) { await ctx.audioWorklet.addModule(PROCESSOR_URL); moduleCtx = ctx; }
      tap = new AudioWorkletNode(ctx, 'cdp-recorder-tap', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
        channelCount: +chanSel.value, channelCountMode: 'explicit', channelInterpretation: 'speakers',
      });
      tap.port.onmessage = onTapMessage;
      tap.connect(ctx.destination);   // silent: the processor writes nothing
      return tap;
    }
    // Each request carries a generation number. A newer pick (or closing the
    // dialog) makes an older one stale: whatever it opened is stopped rather
    // than wired up, so two inputs can never feed the tap at once and no
    // microphone is left running.
    let inputGen = 0;
    async function openInput(deviceId = '') {
      const gen = ++inputGen;
      const stale = () => closed || gen !== inputGen;
      stopStream();
      setStatus('Opening input…');
      const st = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          // A sound-design recorder wants the signal as it is, not as a call would.
          echoCancellation: false, noiseSuppression: false, autoGainControl: false,
          channelCount: { ideal: 2 },
        },
      });
      const drop = () => { st.getTracks().forEach((t) => t.stop()); return null; };
      if (stale()) return drop();
      await ensureContext();
      if (stale()) return drop();
      let node;
      try { node = ctx.createMediaStreamSource(st); }
      catch {
        // Firefox refuses a microphone on a context at another rate: record at
        // the device's rate instead (the Source can resample it afterwards).
        await ensureContext(true);
        if (stale()) return drop();
        node = ctx.createMediaStreamSource(st);
      }
      await ensureTap();
      if (stale() || node.context !== ctx) { try { node.disconnect(); } catch { /* never connected */ } return drop(); }
      stopStream();
      stream = st; srcNode = node;
      srcNode.connect(tap);
      if (ctx.state !== 'running') ctx.resume().catch(() => {});
      const track = stream.getAudioTracks()[0];
      const s = track?.getSettings?.() || {};
      if (!deviceId && s.channelCount) { chanSel.value = s.channelCount >= 2 ? '2' : '1'; chanSel.dispatchEvent(new Event('change')); }
      recBtn.disabled = false;
      const rateNote = ctx.sampleRate !== sampleRate ? ` · ⚠ ${ctx.sampleRate} Hz (session is ${sampleRate} Hz)` : ` · ${ctx.sampleRate} Hz`;
      setStatus(`${track?.label || 'Input'}${rateNote}`, ctx.sampleRate !== sampleRate);
      return s.deviceId || deviceId;
    }
    async function listDevices(current) {
      let devices = [];
      try { devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch { /* none */ }
      if (closed) return;
      dropDevSelect();
      devSel = el('select', {});
      if (!devices.length) devSel.appendChild(el('option', { value: '', textContent: 'Default input' }));
      devices.forEach((d, i) => devSel.appendChild(el('option', { value: d.deviceId, textContent: d.label || `Input ${i + 1}` })));
      if (current && devices.some((d) => d.deviceId === current)) devSel.value = current;
      devSlot.appendChild(devSel);
      devGs = gemSelect(devSel);
      devSel.addEventListener('change', () => switchInput(devSel.value));
      setBusy(state === 'recording' || state === 'stopping');
    }
    async function switchInput(deviceId) {
      recBtn.disabled = true;
      const gen = inputGen + 1;
      try { await openInput(deviceId); }
      catch (e) { if (gen === inputGen && !closed) failInput(e); }
    }
    function failInput(e) {
      recBtn.disabled = true;
      const denied = e?.name === 'NotAllowedError' || e?.name === 'SecurityError';
      setStatus(denied
        ? 'Microphone access was blocked. Allow it for this site in the browser’s settings, then reopen this dialog.'
        : `Couldn’t open the input: ${e?.message || e}`, true);
    }
    navigator.mediaDevices.addEventListener?.('devicechange', onDeviceChange);
    function onDeviceChange() { if (!closed) listDevices(devSel?.value); }

    chanSel.addEventListener('change', () => { if (tap) tap.channelCount = +chanSel.value; levels.length = 0; });

    // ---- recording ---------------------------------------------------------
    function onTapMessage(e) {
      const m = e.data;
      if (m.t === 'level') {
        const now = performance.now();
        m.peaks.forEach((p, c) => {
          const L = levels[c] || (levels[c] = { peak: 0, hold: 0, holdAt: 0, clip: false });
          L.peak = p;
          if (p >= L.hold || now - L.holdAt > PEAK_HOLD_MS) { L.hold = p; L.holdAt = now; }
          if (p >= 0.999) L.clip = true;
        });
        levels.length = m.peaks.length;
      } else if (m.t === 'data' && state !== 'idle') {
        chunks.push(m.ch);
        const n = m.ch[0].length;
        for (let i = 0; i < n; i++) {
          let a = 0;
          for (const c of m.ch) { const v = Math.abs(c[i]); if (v > a) a = v; }
          if (a > binPeak) binPeak = a;
          if (++binFill === BIN) { bins.push(binPeak); binFill = 0; binPeak = 0; }
        }
        frames += n;
        if (state === 'recording' && frames >= MAX_RECORD_SECONDS * ctx.sampleRate) {
          stopRecording();
          setStatus(`Stopped at the ${MAX_RECORD_SECONDS / 60}-minute limit.`, true);
        }
      } else if (m.t === 'stopped' && state === 'stopping') {
        finishTake();
      }
    }
    function setBusy(busy) {
      chanGs.trigger.disabled = busy;
      if (devGs) devGs.trigger.disabled = busy;
      createBtn.disabled = busy || !wav;
      card.classList.toggle('recording', state === 'recording');
      recBtn.querySelector('.rec-lbl').textContent = state === 'recording' ? ' Stop' : wav ? ' Record again' : ' Record';
      recBtn.querySelector('.rec-dot').textContent = state === 'recording' ? '■' : '●';
    }
    async function startRecording() {
      transport.stop();
      if (ctx.state !== 'running') await ctx.resume().catch(() => {});
      chunks = []; frames = 0; bins = []; binFill = 0; binPeak = 0; wav = null;
      transport.setEnabled(false);
      for (const L of levels) if (L) L.clip = false;
      state = 'recording';
      tap.port.postMessage({ cmd: 'start' });
      setBusy(true);
    }
    function stopRecording() {
      if (state !== 'recording') return;
      state = 'stopping';
      recBtn.disabled = true;
      tap.port.postMessage({ cmd: 'stop' });
    }
    function finishTake() {
      recBtn.disabled = false;
      if (!frames) { state = 'idle'; setBusy(false); setStatus('Nothing was recorded — is the input live?', true); return; }
      const nch = chunks[0].length;
      const channelData = Array.from({ length: nch }, () => new Float32Array(frames));
      let off = 0;
      for (const ch of chunks) {
        for (let c = 0; c < nch; c++) channelData[c].set(ch[c] || ch[0], off);
        off += ch[0].length;
      }
      chunks = [];
      wav = encodeWav({ sampleRate: ctx.sampleRate, channelData });
      state = 'recorded';
      drawWave(wave, wav);
      transport.setEnabled(true);
      setBusy(false);
      createBtn.focus();
    }
    recBtn.onclick = () => {
      if (state === 'recording') stopRecording();
      else if (state === 'idle' || state === 'recorded') startRecording();
    };
    meter.onclick = () => { for (const L of levels) if (L) L.clip = false; };

    // ---- drawing -----------------------------------------------------------
    function fitCanvas(cvs) {
      const dpr = devicePixelRatio || 1;
      const w = Math.max(1, Math.round(cvs.clientWidth * dpr)), h = Math.max(1, Math.round(cvs.clientHeight * dpr));
      if (cvs.width !== w || cvs.height !== h) { cvs.width = w; cvs.height = h; }
      return { w, h, dpr };
    }
    const dbX = (db, w) => Math.max(0, Math.min(1, (db - METER_FLOOR_DB) / -METER_FLOOR_DB)) * w;
    function drawMeter() {
      const { w, h, dpr } = fitCanvas(meter);
      const g = meter.getContext('2d');
      const ink = cssVar('--ink', '#000'), paper = cssVar('--paper', '#fff');
      g.fillStyle = paper; g.fillRect(0, 0, w, h);
      const nch = Math.max(1, levels.length);
      const clipW = Math.round(8 * dpr), barW = w - clipW - Math.round(3 * dpr);
      const lane = h / nch;
      let top = -Infinity;
      for (let c = 0; c < nch; c++) {
        const L = levels[c] || { peak: 0, hold: 0, clip: false };
        const y = Math.round(c * lane + dpr), bh = Math.max(1, Math.round(lane - 2 * dpr));
        g.fillStyle = ink;
        g.fillRect(0, y, dbX(toDb(L.peak), barW), bh);
        const hx = dbX(toDb(L.hold), barW);
        if (hx > 0) g.fillRect(Math.max(0, hx - dpr * 2), y, dpr * 2, bh);
        g.fillStyle = L.clip ? '#d22' : paper;
        g.fillRect(w - clipW, y, clipW, bh);
        g.strokeStyle = ink; g.lineWidth = dpr;
        g.strokeRect(w - clipW + dpr / 2, y + dpr / 2, clipW - dpr, bh - dpr);
        top = Math.max(top, toDb(L.hold));
      }
      // -48 … -6 dB ticks, inverted so they show both on and off the bar
      g.globalCompositeOperation = 'difference';
      g.fillStyle = '#fff';
      for (const db of [-48, -36, -24, -12, -6]) g.fillRect(Math.round(dbX(db, barW)), 0, dpr, h);
      g.globalCompositeOperation = 'source-over';
      meterDb.textContent = top > -Infinity ? `${top.toFixed(1)} dB` : '-∞ dB';
    }
    function drawLiveWave() {
      const { w, h } = fitCanvas(wave);
      const g = wave.getContext('2d');
      g.fillStyle = cssVar('--paper', '#fff'); g.fillRect(0, 0, w, h);
      g.fillStyle = cssVar('--ink', '#000');
      const mid = h / 2;
      g.fillRect(0, Math.floor(mid), w, 1);
      if (!bins.length) return;
      // Fill the width over at least 10 s, then keep squeezing as the take grows.
      const total = Math.max(bins.length, Math.ceil((10 * ctx.sampleRate) / BIN));
      for (let x = 0; x < w; x++) {
        const a = Math.floor((x / w) * total), b = Math.max(a + 1, Math.floor(((x + 1) / w) * total));
        if (a >= bins.length) break;
        let p = 0;
        for (let i = a; i < b && i < bins.length; i++) if (bins[i] > p) p = bins[i];
        const hh = Math.max(1, p * mid);
        g.fillRect(x, mid - hh, 1, hh * 2);
      }
    }
    function frame() {
      if (closed) return;
      drawMeter();
      if (state === 'recording' || state === 'stopping') {
        drawLiveWave();
        timeEl.textContent = fmtTime(frames / (ctx?.sampleRate || sampleRate));
      } else if (state === 'recorded') {
        timeEl.textContent = fmtTime(frames / ctx.sampleRate);
      }
      raf = requestAnimationFrame(frame);
    }
    raf = requestAnimationFrame(frame);

    // ---- close -------------------------------------------------------------
    async function close(create) {
      if (closed) return;
      if (create && wav) {
        try { onCreate(wav, nameIn.value.trim() || defaultName()); }
        catch (e) { onError(e); }
      }
      closed = true;
      inputGen++;
      cancelAnimationFrame(raf);
      detachEsc();
      navigator.mediaDevices.removeEventListener?.('devicechange', onDeviceChange);
      transport.stop(); transport.dispose?.();
      stopStream();
      try { tap?.disconnect(); } catch { /* gone */ }
      ctx?.close().catch(() => {});
      dropDevSelect();
      chanGs.trigger.popoverTargetElement?.remove();
      card.hidePopover(); card.remove();
      resolve();
    }
    cancelBtn.onclick = () => close(false);
    createBtn.onclick = () => close(true);
    nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !createBtn.disabled) { e.preventDefault(); close(true); } });
    const detachEsc = escCloses(card, () => { if (state === 'recording') stopRecording(); else close(false); });
    recBtn.focus();

    // First open asks for permission; device labels are only readable after it.
    (async () => {
      try {
        const id = await openInput('');
        await listDevices(id ?? '');
      } catch (e) {
        failInput(e);
        await listDevices('');
      }
    })();
  });
}
