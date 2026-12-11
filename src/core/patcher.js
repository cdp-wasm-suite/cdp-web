// The modular patcher UI: draggable GEM windows (nodes) on the desktop, wired with
// cables, run on demand from an Output window. Built on the shared GEM helpers
// (ui.js), the execution engine (graph.js) and the cdp-wasm package.
import {
  $, el, dropdown, openMenuAt, gemSelect, gemAlert, gemPrompt, initTooltips, initTouchGestures, numField, paramRow, paramGrid, fitParamGrid, makeEnvelopeEditor, parseBrk,
  drawWave, drawWaveCache, wavDuration, log, setLogSink, ENVELOPE_PARAMS, axisFlags, makePartialsEditor, saveWavFile,
  canSaveFile, inEmbeddedHost, wavFileName, qrPanel, escCloses,
} from '../ui/ui.js';
import { GraphRunner, validateConnection, byId, inEdge, inEdges, portKind, portAccepts, outPortsOf, GENERATORS, genById, applyGenerator, genDuration, envToBrk, envToPoints, layoutGraph } from './graph.js';
import { FAUST_PRESETS, DEFAULT_CODE, compileFaust, renderFaust } from '../dsp/faust.js';
import { CSOUND_PRESETS, DEFAULT_CSOUND_CODE, compileCsound, renderCsound, loadCsoundLibraries } from '../dsp/csound.js';
import { EFFECTS, effectsByCategory, wavToAudioBuffer, encodeWav, decodeAudio, paramRange, extractEnvelope, getPitch } from 'cdp-wasm';
import { RECIPES } from '../data/recipes.js';
import { openWaveformEditor } from '../viz/waveform-editor.js';
import { openRecorderDialog, recordingSupported } from '../ui/recorder.js';
import { openBpfEditor } from '../viz/bpf-editor.js';
import { activeView } from '../viz/active-view.js';
import { createPlayer } from '../dsp/player.js';
import { createKeyboard } from '../ui/keyboard.js';
import { THEMES, applyTheme, currentTheme, themeColors, FONTS, applyFont, currentFont } from '../ui/themes.js';
import { initTempo, getBpm, setBpm } from '../data/tempo.js';
import { getPvoc, setPvoc, isDefaultPvoc, pvocLabel, pvocResolution, POINTS_CHOICES, OVERLAP_CHOICES } from '../data/pvoc.js';
import { fuzzyMatch } from '../data/fuzzy.js';
import { openManual, setManualInsert, manualHasPage } from '../ui/manual.js';
import { openCodeEditor, refreshCodeEditor, setCodeEditorErrors, setCodeEditorWav, closeCodeEditor, codeEditorPreviewWav, isCodeEditorOpen, textEditButton } from '../ui/code-editor.js';
import { beginNativeDragOut, hostSupportsDragOut, prepareNativeDragOut } from './host-bridge.js';
import { putWav, getWav, listWavs, removeWav, clearWavs, storeUsage, setStoreDiagnostics } from './audio-store.js';
import { shareSupported, encodeShare, decodeShare, getShareParam, shareParamFromText, stripShareParam } from './share.js';
import { resolvePatchView } from './patch-view.js';
import { planEncapsulate, planDeencapsulate, subPorts, nextIoName } from './subpatch.js';
import { spatialFeatureDisabled, SPATIAL_POSITION_PARAMS, SPATIAL_ROTATION_PARAMS, SPATIAL_ROOM_PARAMS, ROOM_MATERIALS, SAF_DEFAULT_HRIR_URL } from '../dsp/spatial.js';

const SVGNS = 'http://www.w3.org/2000/svg';
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// The bundled CDP demo sounds (audio/, shipped with the app and the dist bundle),
// offered as one-click examples in the Source node's URL… dialog. Same relative
// addresses the sound-file recipes use, so they resolve wherever the app is served.
export const DEMO_SOUNDS = [
  { label: 'marimba', value: 'audio/marimba.wav', title: 'short pitched percussion — audio/marimba.wav' },
  { label: 'horn', value: 'audio/horn.wav', title: 'sustained instrument tone — audio/horn.wav' },
  { label: 'speech', value: 'audio/speech.wav', title: 'spoken counting voice — audio/speech.wav' },
  { label: 'frog', value: 'audio/frog.wav', title: 'textural / animal sound — audio/frog.wav' },
];

// SAF spatial nodes (see ../dsp/spatial.js). Their type-specific settings live
// on n.spatial; automatable angles live in n.state like any other param row.
const SPATIAL_KEY = 'cdp-web-spatial';
const SPATIAL_SCHEMA_VERSION = 2;
const SPATIAL_TYPES = new Set(['spatialBinauralPanner', 'spatialVbap', 'spatialHoaEncode', 'spatialHoaRotate', 'spatialHoaBinaural', 'spatialHoaDecode', 'spatialRoom', 'spatialConvolver']);
const SPATIAL_TITLES = {
  spatialBinauralPanner: 'SAF Binaural Panner', spatialVbap: 'SAF VBAP Panner',
  spatialHoaEncode: 'SAF HOA Encode', spatialHoaRotate: 'SAF HOA Rotate',
  spatialHoaBinaural: 'SAF HOA Binaural', spatialHoaDecode: 'SAF HOA Decode',
  spatialRoom: 'SAF Room', spatialConvolver: 'SAF Convolver',
};
// Output channels follow the list, and azimuth grows to the left, so the
// presets list left before right: Stereo renders a normal L/R file.
const SPATIAL_LAYOUTS = {
  stereo: '30 0, -30 0',
  quad: '45 0, -45 0, 135 0, -135 0',
  octagon: '22.5 0, -22.5 0, 67.5 0, -67.5 0, 112.5 0, -112.5 0, 157.5 0, -157.5 0',
};
const VBAP_DEFAULT = { layout: 'stereo', speakerText: SPATIAL_LAYOUTS.stereo, dimension: 0, updateIntervalMs: 10 };
const BINAURAL_PANNER_DEFAULT = { hrirUrl: SAF_DEFAULT_HRIR_URL, updateIntervalMs: 3 };
const HOA_ENCODE_DEFAULT = { order: 1, norm: 1 };
const HOA_ROTATE_DEFAULT = { order: '', rollPitchYaw: 0 };
const HOA_BINAURAL_DEFAULT = { order: '', norm: 1, hrirUrl: SAF_DEFAULT_HRIR_URL };
const HOA_DECODE_DEFAULT = { layout: 'stereo', speakerText: SPATIAL_LAYOUTS.stereo, order: '', norm: 1 };
const CONVOLVER_DEFAULT = { wet: 1, dry: 0, normalise: 1 };
const ROOM_DEFAULT = { length: 8, width: 6, height: 3, material: 'plaster', listenerX: 0.3, listenerY: 0.5, listenerZ: 0.5, irTime: 0.5, order: 1, norm: 1 };

export function startPatcher(cdp, audioCtx, sampler = null) {
  const player = createPlayer(audioCtx);  // one shared voice across all nodes + the waveform editor

  // ---- sampler keyboard ------------------------------------------------------
  // A retro on-screen MIDI keyboard docked at the bottom. It drives `sampler`,
  // whose DSP runs either in the native plugin host (notes forwarded as MIDI) or in
  // the browser via Web Audio — auto-detected. Hidden by default; the View menu
  // toggles it and the choice travels with the patch (serialize()/loadPatch),
  // so New patch / Open restore the sampler's shown state along with the graph.
  let keyboard = null;
  function ensureKeyboard() {
    if (!keyboard && sampler) keyboard = createKeyboard(sampler);
    return keyboard;
  }
  // Show/hide the whole sampler dock; when showing, adopt whatever's rendered.
  function setKeyboardVisible(on) {
    const kb = ensureKeyboard();
    if (!kb) return;
    on ? kb.show() : kb.hide();
    if (on && lastResult) sampler.setSampleFromWav(lastResult);
  }
  function toggleKeyboard() {
    const kb = ensureKeyboard();
    if (!kb) return;
    setKeyboardVisible(!kb.visible);
    persist();   // remember the choice with the patch
  }
  const keyboardVisible = () => !!keyboard && keyboard.visible;
  const desktop = $('desktop');           // the scroll viewport
  const canvas = $('canvas');             // the scroll sizer (sized to the zoomed extent)
  const content = $('canvasContent');     // the zoomable layer nodes + cables live on
  // ---- canvas zoom ----------------------------------------------------------
  // Node coordinates (n.x/n.y) and cable paths are in unscaled "canvas units";
  // `content` carries a CSS transform: scale(zoom) so they render bigger/smaller.
  // Every screen↔canvas-units conversion therefore divides/multiplies by `zoom`.
  const modKey = /Mac|iP(hone|ad|od)/.test(navigator.platform) ? '⌘' : 'Ctrl';   // for menu shortcut hints
  const ZOOM_KEY = 'cdp-web-zoom', ZMIN = 0.25, ZMAX = 3;
  let zoom = 1;
  try { const z = +localStorage.getItem(ZOOM_KEY); if (Number.isFinite(z) && z > 0) zoom = clamp(z, ZMIN, ZMAX); } catch {}
  // Debounced: a pinch calls setZoom on every touchmove, and localStorage writes
  // are synchronous — persisting each frame stutters the gesture on mobile.
  let zoomSaveTimer = 0;
  const saveZoom = () => {
    clearTimeout(zoomSaveTimer);
    zoomSaveTimer = setTimeout(() => { try { localStorage.setItem(ZOOM_KEY, String(zoom)); } catch {} }, 250);
  };
  if (zoom !== 1) content.style.transform = `scale(${zoom})`;
  // Grow the canvas so it contains every window (+ margin), but never shrink below
  // the viewport. A wide auto-laid-out chain therefore makes the desktop scroll
  // rather than getting clamped off-screen. The inner `content` layer holds the
  // unscaled bounds; the `canvas` sizer is that times `zoom` so the desktop's
  // scrollbars match the visible (zoomed) extent.
  function growCanvas() {
    let maxX = 0, maxY = 0;
    for (const n of patch.nodes.values()) {
      if (!n.el || !inScope(n)) continue;
      maxX = Math.max(maxX, n.x + n.el.offsetWidth + 80);
      maxY = Math.max(maxY, n.y + n.el.offsetHeight + 80);
    }
    // Fill at least the viewport (measured in canvas units, i.e. screen px / zoom).
    const cw = Math.ceil(Math.max(maxX, desktop.clientWidth / zoom));
    const ch = Math.ceil(Math.max(maxY, desktop.clientHeight / zoom));
    content.style.width = cw + 'px';
    content.style.height = ch + 'px';
    canvas.style.width = Math.ceil(cw * zoom) + 'px';
    canvas.style.height = Math.ceil(ch * zoom) + 'px';
    updateMinimap();
  }
  // Publish the taller port column's socket count on the window, so the CSS
  // min-height can keep the box tall enough to contain its own ports. Run after
  // any change to n.portsIn / n.portsOut — nodes with dynamic I/O (Gather's
  // ± input, a recompiled Faust patch) can outgrow their body by a long way,
  // and everything that measures offsetHeight (canvas growth, auto-arrange,
  // marquee) would under-read the node if the ports hung outside it.
  // Counts DOM children rather than n.inPorts: inline breakpoint sockets
  // (.rowport) are ports too, but they sit in their param row, not the column.
  function syncPortHeight(n) {
    if (!n?.el) return;
    const rows = Math.max(n.portsIn?.childElementCount || 0, n.portsOut?.childElementCount || 0, 1);
    n.el.style.setProperty('--nports', String(rows));
    growCanvas();   // the desk has to reach the lowest socket
  }
  // Set the zoom factor, keeping a screen point fixed under the cursor (or the
  // viewport centre when no anchor is given, e.g. for the keyboard shortcuts).
  function setZoom(z, anchor) {
    z = clamp(z, ZMIN, ZMAX);
    const r = desktop.getBoundingClientRect();
    const px = anchor ? anchor.x - r.left : desktop.clientWidth / 2;    // anchor offset within the viewport
    const py = anchor ? anchor.y - r.top : desktop.clientHeight / 2;
    const cx = (desktop.scrollLeft + px) / zoom;   // canvas-unit point under the anchor, pre-zoom
    const cy = (desktop.scrollTop + py) / zoom;
    zoom = z;
    content.style.transform = z === 1 ? '' : `scale(${z})`;
    growCanvas();   // resize the sizer + minimap for the new scale
    desktop.scrollLeft = cx * z - px;   // keep that point under the anchor
    desktop.scrollTop = cy * z - py;
    saveZoom();
  }
  const zoomBy = (f, anchor) => setZoom(zoom * f, anchor);
  // Fit the whole graph in the viewport: pick the zoom that makes the bounding box
  // of every window (plus a little padding) fit, then centre it. Drives the
  // minimap double-click "see everything" gesture.
  function zoomToFit() {
    const nodes = scopeNodes().filter((n) => n.el && n.type !== 'log');
    if (!nodes.length) return;
    let minX = Infinity, minY = Infinity, maxX = 0, maxY = 0;
    for (const n of nodes) {
      minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.el.offsetWidth); maxY = Math.max(maxY, n.y + n.el.offsetHeight);
    }
    const pad = 40;   // canvas-unit breathing room around the graph
    minX -= pad; minY -= pad; maxX += pad; maxY += pad;
    const boxW = Math.max(1, maxX - minX), boxH = Math.max(1, maxY - minY);
    const vw = desktop.clientWidth, vh = desktop.clientHeight;
    zoom = clamp(Math.min(vw / boxW, vh / boxH), ZMIN, ZMAX);
    content.style.transform = zoom === 1 ? '' : `scale(${zoom})`;
    growCanvas();   // resize the sizer for the new scale (also refreshes the minimap)
    saveZoom();
    desktop.scrollLeft = (minX + boxW / 2) * zoom - vw / 2;   // centre the box
    desktop.scrollTop = (minY + boxH / 2) * zoom - vh / 2;
  }
  // Trackpad pinch (and ⌃+wheel) arrive as wheel events with ctrlKey set; zoom
  // toward the cursor. Plain two-finger scroll (no ctrlKey) keeps native scroll.
  desktop.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomBy(Math.exp(-e.deltaY * 0.0025), { x: e.clientX, y: e.clientY });
  }, { passive: false });
  // iOS Safari exposes page pinch as non-standard gesture events. The patcher
  // zooms the canvas itself (below); suppressing these over the desktop avoids
  // scaling the entire app while leaving one-finger canvas panning live.
  desktop.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });
  desktop.addEventListener('gesturechange', (e) => e.preventDefault(), { passive: false });
  // Two-finger pinch on a touchscreen zooms the canvas, anchored on the midpoint
  // between the fingers (so it also drags the view along as the pinch moves).
  // Touch events, not pointer events: #desktop is a native scroll container, and
  // only preventDefault() on a non-passive touchmove takes the gesture off the
  // scroller — with pointer events the browser pans and sends us pointercancel.
  let pinch = null;          // { dist, zoom } captured at touchstart
  let pinching = false;      // set while a pinch owns the gesture: suspends node drags
  const tDist = (a, b) => Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
  const tMid = (a, b) => ({ x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });
  desktop.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 2) { pinch = null; pinching = false; return; }
    pinch = { dist: Math.max(1, tDist(e.touches[0], e.touches[1])), zoom };
  }, { passive: true });
  desktop.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();      // stop the desktop scrolling under the pinch
    pinching = true;
    const [a, b] = e.touches;
    setZoom(pinch.zoom * (tDist(a, b) / pinch.dist), tMid(a, b));
  }, { passive: false });
  const endPinch = (e) => { if (e.touches.length < 2) { pinch = null; pinching = false; } };
  desktop.addEventListener('touchend', endPinch);
  desktop.addEventListener('touchcancel', endPinch);

  // ---- overview minimap -----------------------------------------------------
  // A small HUD that appears only when the patch is bigger than the visible
  // desktop: it draws every window scaled down, plus a rectangle for the current
  // viewport. Drag it to pan. Node/viewport colours track the active theme.
  const minimap = $('minimap');
  const mmCtx = minimap.getContext('2d');
  let mmScale = 1;
  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#000';
  function updateMinimap() {
    // Draw in unscaled canvas units; the viewport rect converts scaled scroll px
    // back to canvas units via /zoom.
    const cw = content.offsetWidth, ch = content.offsetHeight;            // canvas units
    const vw = desktop.clientWidth, vh = desktop.clientHeight;            // screen px
    if (canvas.offsetWidth <= vw + 1 && canvas.offsetHeight <= vh + 1) { minimap.style.display = 'none'; return; }  // fits — hide
    minimap.style.display = 'block';   // (not '' — the stylesheet default is display:none)
    mmScale = Math.min(200 / cw, 140 / ch);
    const W = Math.max(1, Math.round(cw * mmScale)), H = Math.max(1, Math.round(ch * mmScale));
    const dpr = window.devicePixelRatio || 1;
    minimap.width = W * dpr; minimap.height = H * dpr;
    minimap.style.width = W + 'px'; minimap.style.height = H + 'px';
    const ink = cssVar('--ink'), desk = cssVar('--desk');
    mmCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    mmCtx.clearRect(0, 0, W, H);
    for (const n of patch.nodes.values()) {
      if (!n.el || n.type === 'log' || !inScope(n)) continue;
      mmCtx.fillStyle = ink;
      mmCtx.globalAlpha = 0.55;
      mmCtx.fillRect(n.x * mmScale, n.y * mmScale, Math.max(2, n.el.offsetWidth * mmScale), Math.max(2, n.el.offsetHeight * mmScale));
    }
    mmCtx.globalAlpha = 1;
    mmCtx.strokeStyle = desk; mmCtx.lineWidth = 1.5;
    mmCtx.strokeRect(desktop.scrollLeft / zoom * mmScale + 0.75, desktop.scrollTop / zoom * mmScale + 0.75,
      Math.max(2, vw / zoom * mmScale - 1.5), Math.max(2, vh / zoom * mmScale - 1.5));
  }
  // Drag/click on the minimap pans the desktop so the pointed-at spot is centred.
  function mmPanTo(e) {
    const r = minimap.getBoundingClientRect();
    // (click / mmScale) is a canvas-unit point; *zoom → scaled scroll px.
    desktop.scrollTo({
      left: (e.clientX - r.left) / mmScale * zoom - desktop.clientWidth / 2,
      top: (e.clientY - r.top) / mmScale * zoom - desktop.clientHeight / 2,
    });
  }
  minimap.addEventListener('pointerdown', (e) => {
    e.preventDefault(); minimap.setPointerCapture(e.pointerId); mmPanTo(e);
    const mv = (ev) => mmPanTo(ev);
    const up = () => { minimap.removeEventListener('pointermove', mv); minimap.removeEventListener('pointerup', up); };
    minimap.addEventListener('pointermove', mv); minimap.addEventListener('pointerup', up);
  });
  minimap.addEventListener('dblclick', (e) => { e.preventDefault(); zoomToFit(); });   // "see everything"
  desktop.addEventListener('scroll', () => { if (minimap.style.display !== 'none') updateMinimap(); });
  // growCanvas, not just updateMinimap: the canvas sizer only fills the viewport
  // as measured when it last ran, so a viewport that grows *after* load (e.g. a
  // plugin host restoring its saved editor size, or a live drag-resize) would
  // leave the desktop background showing around a stale, smaller canvas.
  // growCanvas ends by calling updateMinimap, so the minimap stays covered.
  addEventListener('resize', growCanvas);
  const cablesSvg = $('cables');
  // As a Run resolves each node, push its computed audio into that node's preview,
  // so upstream sounds appear — and can be played and dragged out — even if the
  // node was never built by hand.
  const runner = new GraphRunner(cdp, (id, res, port) => {
    if (!res) return;
    if (res.kind === 'bank') {
      // Hand the bank back to the node that made it, so its files list themselves…
      patch.nodes.get(id)?.setBankResult?.(res);
      // …and tell downstream nodes (e.g. a Pick's "item i of N" readout) what the
      // bank cabled into them holds. A sub-patcher resolves once per output, so
      // only that output's cables are told.
      for (const e of patch.edges) if (e.from.node === id && (port == null || e.from.port === port)) patch.nodes.get(e.to.node)?.setBankInfo?.(res);
      return;
    }
    if (res.kind !== 'audio') return;   // skip spectral/breakpoint results
    patch.nodes.get(id)?.setPreviewWav?.(res.bytes);
  });
  const patch = { nodes: new Map(), edges: [], seq: 0, nextId() { return 'n' + (++this.seq); } };
  let zTop = 100, cascade = 0;
  let focusedId = null;         // the window the user last clicked — primary / rename / transport target
  // ---- sub-patcher levels -------------------------------------------------
  // The patch is one flat graph (the runner never sees levels): each node's
  // `parent` is the sub-patcher it lives in, null on the main patch. viewScope
  // is the level on screen; windows and cables of every other level are hidden
  // (.offscope), so the "what is on screen" loops below filter on it.
  let viewScope = null;
  let spawnInto;                // while a sub-patcher spawns its contents: the level new windows join
  const parentOf = (n) => n?.parent ?? null;
  const inScope = (n) => parentOf(n) === viewScope;
  const scopeNodes = () => [...patch.nodes.values()].filter(inScope);
  const edgeScope = (e) => parentOf(patch.nodes.get(e.from.node));
  const childrenOf = (id) => [...patch.nodes.values()].filter((n) => n.parent === id);
  const selection = new Set();  // node ids in the multi-selection — drives move / copy / delete
  let lastResult = null;        // most recent rendered WAV (for File ▸ Save result…)
  let lastResultStale = false;  // …and whether the graph changed since it rendered
  let lastResultLabel = '';     // …and the label of the Output window that rendered it
  let programList = [], spectralSet = new Set();
  let history = [], histIndex = -1;  // serialized-state snapshots for undo / redo
  // loadPatch reconstructs a graph in two phases (nodes now, cables next frame).
  // Suppress persistence until the transaction is complete so plugin state never
  // observes a half-restored graph. The serial prevents an older queued frame from
  // ending a newer load transaction.
  let applyingPatch = false, patchLoadSerial = 0;
  let clipboard = null, pasteCascade = 0;   // copied subgraph (in-memory; also mirrored to the system clipboard)
  const waveScopes = [];             // {cvs,getWav,live,snap} mini-scopes to recolour on theme change + animate
  // The code-editor modal's preview strip joins the pool too, so it gets the
  // moving playhead and theme/tempo redraws; its getter returns null whenever
  // the modal is closed, which parks the scope.
  waveScopes.push({ cvs: document.getElementById('codeEditorWave'), getWav: codeEditorPreviewWav });
  const redrawScope = (s) => {
    const wav = s.getWav();
    if (wav) drawWave(s.cvs, wav);
    else if (s.getCache) drawWaveCache(s.cvs, s.getCache());
  };
  const redrawScopes = () => { for (const s of waveScopes) if (s.cvs.isConnected) redrawScope(s); };
  addEventListener('themechange', redrawScopes);
  addEventListener('themechange', () => updateMinimap());   // re-read --ink for the new theme
  addEventListener('tempochange', redrawScopes);   // refresh beat gridlines

  // ---- mini-waveform playheads ----------------------------------------------
  // While the shared player runs, draw a moving playhead on whichever mini scope
  // shows the playing audio. Each scope snapshots its static waveform once at
  // playback start (cheap blit + line per frame, no per-frame re-decode) and
  // restores it when its audio stops. One rAF loop covers every node.
  let phRaf = 0;
  function restoreScope(s) { if (s.cvs.isConnected) redrawScope(s); s.live = false; s.snap = null; }
  function tickPlayheads() {
    phRaf = 0;
    const frac = player.progress();
    const { ink } = themeColors();
    const lw = Math.max(1, Math.round(devicePixelRatio || 1));
    for (const s of waveScopes) {
      if (!s.cvs.isConnected) { s.live = false; s.snap = null; continue; }
      // Skip zero-sized scopes (hidden — e.g. a Faust effect's genBox wave):
      // snapshotting a 0×0 canvas makes drawImage throw.
      if (frac != null && player.isPlaying(s.getWav()) && s.cvs.width > 0 && s.cvs.height > 0) {
        if (!s.live) {   // snapshot the static waveform once, before overlaying
          const o = document.createElement('canvas'); o.width = s.cvs.width; o.height = s.cvs.height;
          o.getContext('2d').drawImage(s.cvs, 0, 0);
          s.snap = o; s.live = true;
        }
        const ctx = s.cvs.getContext('2d');
        ctx.drawImage(s.snap, 0, 0);
        ctx.fillStyle = ink;
        ctx.fillRect(Math.round(frac * s.cvs.width) - (lw >> 1), 0, lw, s.cvs.height);
      } else if (s.live) {
        restoreScope(s);
      }
    }
    if (player.isPlaying()) phRaf = requestAnimationFrame(tickPlayheads);
  }
  // Wake the loop on any play/stop; it self-schedules while a voice is live, and
  // the wake on stop runs one final pass that restores the static waveforms.
  player.on(() => { if (!phRaf) phRaf = requestAnimationFrame(tickPlayheads); });

  const STORE_KEY = 'cdp-web-patch';
  // Inside the plugin the graph is per-instance document state owned by the host,
  // not shared browser localStorage (all plugin instances share one origin). We
  // route it to C++ instead — see persist()/readSaved() and the graph handler.
  const inPlugin = () => typeof IPlugSendMsg === 'function';
  // Embedded in a native WebView host (DAW extension) — signalled by the #cdpHost
  // session hash (see host-bridge.js). Together with inPlugin this covers every
  // native WebView we run inside, vs. a plain browser tab.
  const isEmbedded = inEmbeddedHost;
  const inNativeHost = () => inPlugin() || isEmbedded();
  // The rendered audio mid-drag from some node's ⠿ handle, so the canvas drop
  // handler can clone it into a new Source: { wav, name }. Set on dragstart,
  // cleared on dragend/drop.
  let draggingWav = null;
  // Native drag preparation is done when a node renders (and refreshed on hover
  // for handles whose audio isn't the prepared one), so the AppKit mouse-drag
  // monitor never waits behind a large PCM bridge transfer after the handle is
  // already moving.
  let nativeSampleWav = null, nativePreparedWav = null, nativePreparedLabel = null;
  // Drop a node's ⠿ handle onto the canvas → a new Source node holding that
  // rendered WAV, placed where it was dropped. Works in every context (browser,
  // extension, plugin); dropping outside the window is the desktop path handled by
  // the handle's own DownloadURL drag (plain browser only). This is a same-page
  // drag, so `draggingWav` (set on dragstart) is the signal — don't gate on
  // dataTransfer.types, which WebKit doesn't reliably expose for custom MIME types
  // during dragover.
  desktop.addEventListener('dragover', (e) => {
    // An OS file drag (a .cdp patch from Finder/Explorer) carries the Files type;
    // in-app drags never do, so this can't shadow the node-clone gesture below.
    if (!draggingWav && [...(e.dataTransfer?.types || [])].includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      return;
    }
    if (!draggingWav) return;
    e.preventDefault();               // allow the drop
    e.dataTransfer.dropEffect = 'copy';
  });
  desktop.addEventListener('drop', async (e) => {
    // OS file drops onto the canvas: a .cdp/.json patch replaces the document
    // (same as File ▸ Open patch…); audio files land as Source nodes, .dsp
    // files as Faust devices and .csd/.orc files as Csound devices, placed at
    // the drop point (cascaded when several).
    // Anything else is swallowed with a hint — letting it through would
    // navigate the browser away from the app.
    if (!draggingWav) {
      const files = [...(e.dataTransfer?.files || [])];
      if (!files.length) return;   // an in-app drag (e.g. a waveform-editor region)
      e.preventDefault();
      const r = desktop.getBoundingClientRect();
      const x = (desktop.scrollLeft + e.clientX - r.left) / zoom;
      const y = (desktop.scrollTop + e.clientY - r.top) / zoom;
      const patchFile = files.find((f) => /\.(cdp|json)$/i.test(f.name));
      if (patchFile) {
        if (files.length > 1) log(`opening ${patchFile.name} — the other dropped files were ignored`);
        try { loadPatch(JSON.parse(await patchFile.text()), { resetSample: true }); }
        catch (err) { logError('open failed: ' + err.message); }
        return;
      }
      const isAudio = (f) => f.type.startsWith('audio/') || /\.(wav|aiff?|aifc|flac|mp3|ogg|oga|opus|m4a|caf)$/i.test(f.name);
      let placed = 0;
      const place = (n) => { const o = 30 * placed++; n.x = x + o; n.y = y + o; n.el.style.left = n.x + 'px'; n.el.style.top = n.y + 'px'; };
      for (const f of files) {
        if (isAudio(f)) {
          const src = spawnSource(); place(src);
          try { src.setWav(await fileToWav(f), f.name); }
          catch (err) { logError(`couldn't decode ${f.name}: ${err.message}`); }
        } else if (/\.dsp$/i.test(f.name)) {
          const code = await f.text();
          // Compile once up front to learn the DSP's shape so the window spawns
          // with the right identity; spawnFaust recompiles anyway and surfaces
          // any error in the node itself if the code is broken.
          let kind = 'effect';
          try { kind = (await compileFaust(code)).nSources === 0 ? 'generator' : 'effect'; } catch { /* node shows the error */ }
          place(spawnFaust(kind, { code }));
        } else if (/\.(csd|orc)$/i.test(f.name)) {
          const code = await f.text();
          // As above: the compiled shape picks the window's identity.
          let kind = 'effect';
          try { kind = (await compileCsound(code)).nSources === 0 ? 'generator' : 'effect'; } catch { /* node shows the error */ }
          place(spawnCsound(kind, { code }));
        } else {
          logError(`can't open "${f.name}" — drop audio, .dsp (Faust), .csd (Csound) or .cdp patch files`);
        }
      }
      if (placed) recordHistory();
      return;
    }
    e.preventDefault();
    const { wav, name } = draggingWav;
    draggingWav = null;
    if (!wav) return;
    cloneWavTo(wav, e.clientX, e.clientY, name);
  });
  // Land a rendered WAV in a new Source node at a screen point. Shared by the
  // HTML5 drop above and the touch/Option drag on a node's ⠿ handle.
  function cloneWavTo(wav, clientX, clientY, label) {
    // Screen point → canvas units (undo the viewport scroll + zoom).
    const r = desktop.getBoundingClientRect();
    const x = (desktop.scrollLeft + clientX - r.left) / zoom;
    const y = (desktop.scrollTop + clientY - r.top) / zoom;
    const src = spawnSource();
    src.setWav(wav, label || 'from output');
    src.x = x; src.y = y; src.el.style.left = x + 'px'; src.el.style.top = y + 'px';
    recordHistory();
    return src;
  }
  // Set while the stored-audio inspector is open, so adding a sound from it can
  // tell the list to redraw — the row it came from is now "in this patch".
  let storeListRefresh = null;
  // Bring a stored sound into the open patch as a Source (the inspector's + button).
  // The audio stays in IndexedDB until here, so listing the store never has to hold
  // it; the new Source then adopts the key rather than hashing and re-writing bytes
  // the store already has. It lands at the next cascade position, like any other
  // added window, and comes to the front so it isn't lost behind the dialog.
  async function addStoredToPatch(key, name) {
    const rec = await getWav(key);
    if (!rec?.bytes) { logError('that audio is no longer in the store'); storeListRefresh?.(); return null; }
    const label = name || rec.name || 'stored audio';
    const src = spawnSource();
    src.setWav(rec.bytes, label, { store: false });
    src.source.wavKey = key;
    revealNode(src);
    recordHistory();
    persist();                       // the key is part of the document
    log(`added "${label}" from stored audio`);
    storeListRefresh?.();
    return src;
  }
  // Hand the native host the WAV it should drag out, unless it already has this
  // one. The plugin drags *the sampler's* sample, so the bytes go over the bridge
  // first; `prepareNativeDragOut` then materialises them as a temp file the OS
  // drag can carry. Kept in step with the eager prepare in an Output's render.
  function ensureNativeDragPrepared(wav, label = '', force = false) {
    if (!wav || !hostSupportsDragOut()) return false;
    if (!force && nativePreparedWav === wav && nativePreparedLabel === label) return true;
    if (nativeSampleWav !== wav && sampler) {
      sampler.setSampleFromWav(wav);
      nativeSampleWav = wav;
    }
    prepareNativeDragOut(wavFileName(label));
    nativePreparedWav = wav; nativePreparedLabel = label;
    return true;
  }
  // Wire a button as a drag handle for one rendered sound. Four gestures share it,
  // resolved by pointer type, modifier and where the pointer goes:
  //   • plugin, plain mouse drag → a real OS drag owned by AppKit (the file can
  //     cross the process boundary onto a DAW track).
  //   • plugin, Option-drag, or touch anywhere → an in-page ghost drag; releasing
  //     over the canvas clones the sound into a new Source.
  //   • plain browser, drag onto the canvas → the same clone, via HTML5 drop.
  //   • plain browser, drag out of the window → a file, via the DownloadURL flavour.
  // getWav() is read at gesture time, so a handle always drags the node's latest
  // render. A disabled button starts no drag at all, which is how "nothing
  // rendered yet" is expressed — callers flip `disabled`, not these listeners.
  function attachDragOut(btn, { getWav, getName }) {
    const label = () => getName() || '';
    // Usually already prepared when the node rendered. Refreshing on entry covers
    // returning to an older node after something else rendered last.
    btn.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse') ensureNativeDragPrepared(getWav(), label());
    });
    btn.addEventListener('pointerdown', (e) => {
      const wav = getWav();
      const nativeHostDrag = e.pointerType === 'mouse' && wav && hostSupportsDragOut();
      // The plugin's unmodified mouse gesture belongs to the native OS so it can
      // cross the process boundary reliably. Option-drag explicitly chooses the
      // in-page clone gesture instead.
      if (nativeHostDrag && !e.altKey) {
        e.preventDefault();
        ensureNativeDragPrepared(wav, label());
        beginNativeDragOut();
        return;
      }
      const internalMouseDrag = nativeHostDrag && e.altKey;
      // Touch never starts an HTML5 drag (iOS fires no dragstart from a finger),
      // so the same gesture runs on pointer events: press, drag onto the canvas,
      // release → a Source lands where you let go, with a ghost following the
      // finger. Releasing without moving drops it into the middle of the view,
      // so a plain tap still does something visible. The handle carries
      // touch-action:none, or the desktop would scroll out from under the drag.
      if (!internalMouseDrag && e.pointerType !== 'touch') return;
      if (!wav) return;
      e.preventDefault();
      e.stopPropagation();   // a title-bar handle must not also start a window move
      btn.setPointerCapture(e.pointerId);
      const sx = e.clientX, sy = e.clientY;
      let ghost = null;
      const at = (ev) => { ghost.style.left = ev.clientX + 'px'; ghost.style.top = ev.clientY + 'px'; };
      const mv = (ev) => {
        if (!ghost) {
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 10) return;   // not a drag yet
          ghost = el('div', { class: 'drag-ghost', textContent: `⠿ ${label() || 'sound'}` });
          document.body.appendChild(ghost);
        }
        at(ev);
      };
      const cleanup = () => {
        btn.removeEventListener('pointermove', mv);
        btn.removeEventListener('pointerup', up);
        btn.removeEventListener('pointercancel', cancel);
        ghost?.remove();
      };
      const up = (ev) => {
        cleanup();
        const r = desktop.getBoundingClientRect();
        const inside = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
        if (!ghost && e.pointerType === 'touch') cloneWavTo(wav, r.left + r.width / 2, r.top + r.height / 2, label());   // touch tap: centre
        else if (inside) cloneWavTo(wav, ev.clientX, ev.clientY, label());
      };
      const cancel = () => { cleanup(); };
      btn.addEventListener('pointermove', mv);
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointercancel', cancel);
    });
    btn.addEventListener('dragstart', (e) => {
      const wav = getWav();
      if (!wav) { e.preventDefault(); return; }
      // Native plugin drags use the pointer-capture path above; allowing WebKit
      // to start its own session here would race the AppKit drag at the edge.
      if (hostSupportsDragOut()) { e.preventDefault(); return; }
      e.stopPropagation();
      draggingWav = { wav, name: label() };   // for the in-canvas drop → new Source
      e.dataTransfer.setData('application/x-cdp-source', '1');
      e.dataTransfer.effectAllowed = 'copy';
      // Only offer the file to the OS in a plain browser. In a native WebView host
      // (extension/plugin), WebKit escalates a DownloadURL drag into a native file
      // promise — the macOS "+" copy cursor — which takes over the drag session and
      // swallows the in-page drop, so the canvas never sees it. Omitting it keeps
      // the drag a plain in-page HTML5 drag, so `drop` fires on the canvas.
      let url = null;
      if (!inNativeHost()) {
        url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
        e.dataTransfer.setData('DownloadURL', `audio/wav:${wavFileName(label())}:${url}`);
      }
      btn.addEventListener('dragend', () => {
        draggingWav = null;
        if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, { once: true });
    });
    return btn;
  }
  // The ⠿ handle itself: one 18px chrome button, used in node title bars and in
  // bank rows. Starts disabled — nothing has rendered yet.
  function makeDragHandle({ getWav, getName }, opts = {}) {
    const btn = el('button', {
      class: opts.class || 'gwin-drag', type: 'button', textContent: '⠿', disabled: true,
      draggable: !hostSupportsDragOut(), style: 'cursor: grab; touch-action: none',
      title: opts.title || (hostSupportsDragOut()
        ? 'Drag this sound to a DAW, desktop or Finder — Option-drag onto the desktop to make a Source'
        : 'Drag this sound onto the desktop to make a new Source — or out to your desktop / Finder'),
    });
    return attachDragOut(btn, { getWav, getName });
  }
  // A host can inject its own action button(s) into every Output node's footer
  // (e.g. an "Apply" button) via window.__cdpHost.registerOutputAction.
  // The factory is (outputNode) => Element | Element[]; it replaces whatever the
  // last registration produced. Applied to existing and future Output nodes.
  let outputActionFactory = null;
  const applyOutputAction = (n) => {
    if (!n || !n.actionsEl) return;
    n.actionsEl.replaceChildren();
    if (!outputActionFactory) return;
    const made = outputActionFactory(n);
    (Array.isArray(made) ? made : [made]).filter(Boolean).forEach((e) => n.actionsEl.appendChild(e));
  };
  // Source WAVs are part of the patch document and must always be embedded in
  // host state. Generated/output previews are optional caches, so only small
  // ones are embedded; larger previews get the fixed-size envelope below.
  const MAX_EMBED_PREVIEW_WAV = 1024 * 1024;   // 1 MB of WAV bytes
  const WAVE_CACHE_BINS = 512;
  const bytesToB64 = (bytes) => {
    let bin = ''; const CH = 0x8000;
    for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(bin);
  };
  const b64ToBytes = (b64) => {
    const bin = atob(b64); const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };
  // A WAV object never changes in place, so cache both its thumbnail envelope and
  // (when small) base64 once. persist() can run for every slider tick; decoding and
  // re-encoding audio there would otherwise make immediate native shadowing costly.
  const audioStateCache = new WeakMap();
  const waveEnvelopeCache = new WeakMap();
  // The fixed-size thumbnail on its own. Browser persistence wants this without
  // the base64 copy of the audio that audioState() also builds for host state.
  function waveEnvelope(wav) {
    if (!wav) return null;
    if (waveEnvelopeCache.has(wav)) return waveEnvelopeCache.get(wav);
    let out = null;
    try {
      const { channelData, length, sampleRate } = decodeAudio(wav);
      const peaks = new Int16Array(WAVE_CACHE_BINS * 2);
      for (let b = 0; b < WAVE_CACHE_BINS; b++) {
        const start = Math.floor(b * length / WAVE_CACHE_BINS);
        const end = Math.max(start + 1, Math.floor((b + 1) * length / WAVE_CACHE_BINS));
        let min = 1, max = -1;
        for (const data of channelData) {
          for (let i = start; i < end && i < length; i++) {
            const v = data[i] || 0;
            if (v < min) min = v;
            if (v > max) max = v;
          }
        }
        if (max < min) min = max = 0;
        peaks[b * 2] = Math.round(clamp(min, -1, 1) * 32767);
        peaks[b * 2 + 1] = Math.round(clamp(max, -1, 1) * 32767);
      }
      out = {
        v: 1,
        bins: WAVE_CACHE_BINS,
        duration: length / (sampleRate || 44100),
        peaksB64: bytesToB64(new Uint8Array(peaks.buffer)),
      };
    } catch { /* malformed/unsupported audio: omit the visual cache */ }
    waveEnvelopeCache.set(wav, out);
    return out;
  }
  function audioState(wav) {
    if (!wav) return null;
    const previous = audioStateCache.get(wav);
    if (previous) return previous;
    const out = {};
    const wave = waveEnvelope(wav);
    if (wave) out.wave = wave;
    if (wav.length <= MAX_EMBED_PREVIEW_WAV) out.wavB64 = bytesToB64(wav);
    audioStateCache.set(wav, out);
    return out;
  }
  // ---- Source audio persistence (browser) -----------------------------------
  // A Source is document input: unlike a generator's output or a rendered result
  // it can't be recomputed, so losing it on reload loses work. The patch JSON is
  // far too small a place for WAVs, so the bytes go to a content-addressed
  // IndexedDB store (audio-store.js) and the patch carries only the key.
  // A native host embeds source audio in its own state, so this is browser-only.
  // The sound's waveform thumbnail rides along in the same record, so the two
  // share one lifetime: clearing the store never leaves a picture of audio that
  // has gone, and a share link doesn't carry ~2.8 KB of peaks per Source.
  setStoreDiagnostics((msg) => logError(msg + ' — Source audio will last this session only'));
  function rememberSourceAudio(n, wav) {
    n.source.wavKey = null;
    if (!wav || inNativeHost()) return;
    putWav(wav, n.source.name || '', waveEnvelope(wav)).then((key) => {
      refreshStoreNote();                 // the store just grew
      if (n.source.wav !== wav) return;   // superseded while we were hashing
      n.source.wavKey = key;
      if (key) persist();                 // the key is part of the document
    });
  }
  // Restore a Source from the store: one lookup brings back both its waveform and
  // its audio. Missing (another machine, a cleared store) leaves the node empty
  // but named, so it's obvious which file to reopen.
  function restoreSourceAudio(n, key, name, { showWave, apply }) {
    return getWav(key).then((rec) => {
      if (!rec || n.source.wav) return;
      n.source.wavKey = key;              // already stored — don't re-put it
      if (rec.wave) showWave(rec.wave);   // the picture first, then the audio
      apply(rec.bytes, name || rec.name || 'Source');
    }).catch(() => { /* the node stays empty; the name still shows */ });
  }
  // Large Source files are encoded once, then reused by every immediate host
  // snapshot. Keeping this separate from audioStateCache prevents a large Source
  // WAV shared with an Output preview from accidentally bypassing the preview cap.
  const fullWavB64Cache = new WeakMap();
  function fullWavB64(wav) {
    if (!wav) return null;
    let encoded = fullWavB64Cache.get(wav);
    if (!encoded) { encoded = bytesToB64(wav); fullWavB64Cache.set(wav, encoded); }
    return encoded;
  }
  function addAudioState(target, wav, { fullWav = false } = {}) {
    const cached = audioState(wav);
    if (!cached) return;
    if (cached.wave) target.wave = cached.wave;
    const wavB64 = fullWav ? fullWavB64(wav) : cached.wavB64;
    if (wavB64) target.wavB64 = wavB64;
  }

  const node = (id) => patch.nodes.get(id);
  const cascadePos = () => { const o = (cascade++ % 9) * 30; return { x: 30 + o, y: 30 + o }; };
  // Any parameter / graph / source change makes rendered outputs out of date.
  const markDirty = () => { if (lastResult) lastResultStale = true; for (const n of patch.nodes.values()) n.markStale && n.markStale(); persist(); };
  function spatialEnabled() { return !spatialFeatureDisabled(); }
  function setSpatialEnabled(on) {
    try { localStorage.setItem(SPATIAL_KEY, on ? '1' : '0'); } catch {}
    log(on ? 'SAF spatial audio enabled' : 'SAF spatial audio disabled');
  }

  // ---- auto-render ----------------------------------------------------------
  // When on, committing a parameter edit re-renders any out-of-date Output. The
  // trigger is the `change` event (fires on mouse-up / commit), NOT the per-tick
  // `input` during a drag — so a slider re-renders once you let go, not 60×/sec.
  // Off by default; the choice persists across sessions.
  const AUTO_RENDER_KEY = 'cdp-web-autorender';
  let autoRender = false;
  try { autoRender = localStorage.getItem(AUTO_RENDER_KEY) === 'true'; } catch { /* storage disabled */ }
  let autoRenderBusy = false, autoRenderPending = false;
  async function runAutoRender() {
    if (autoRenderBusy) { autoRenderPending = true; return; }   // coalesce edits made mid-render
    autoRenderBusy = true;
    try {
      do {
        autoRenderPending = false;
        const outs = [...patch.nodes.values()].filter((n) => n.type === 'output' && n.run && !n.upToDate());
        for (const o of outs) { try { await o.run(); } catch { /* error already logged by doRun */ } }
      } while (autoRenderPending);
    } finally { autoRenderBusy = false; }
  }
  const scheduleAutoRender = () => { if (autoRender) runAutoRender(); };
  function setAutoRender(on) {
    autoRender = !!on;
    try { localStorage.setItem(AUTO_RENDER_KEY, String(autoRender)); } catch { /* storage disabled */ }
    if (autoRender) scheduleAutoRender();   // catch up if something is already out of date
  }
  // A committed edit on any node control (slider release, number/select commit)
  // bubbles a `change` here; editor-overlay controls live on <body>, not desktop.
  desktop.addEventListener('change', scheduleAutoRender);

  // ---- CRT screen effect ----------------------------------------------------
  // Optional scanline/vignette overlay (toggled body class drives the CSS) to
  // give the whole UI an Atari-monitor look. Off by default; persisted.
  const CRT_KEY = 'cdp-web-crt';
  let crt = false;
  try { crt = localStorage.getItem(CRT_KEY) === 'true'; } catch { /* storage disabled */ }
  function setCrt(on) {
    crt = !!on;
    document.body.classList.toggle('crt', crt);
    try { localStorage.setItem(CRT_KEY, String(crt)); } catch { /* storage disabled */ }
  }
  document.body.classList.toggle('crt', crt);   // apply the saved choice on load

  // ---- session sample rate --------------------------------------------------
  // The processing rate for everything synthesised this session: generators emit
  // it (via the cdp-wasm '$SR' token) and Faust generators render at it, so all
  // generator-rooted output + intermediate files carry this rate. Loaded source
  // files keep their own native rate (CDP effects inherit the input rate) — the
  // Source ⓘ button flags any file whose rate differs from this. Persisted.
  const SR_KEY = 'cdp-web-samplerate';
  const SR_CHOICES = [44100, 48000, 96000];
  let sessionRate = 48000;
  try { const v = parseInt(localStorage.getItem(SR_KEY), 10); if (SR_CHOICES.includes(v)) sessionRate = v; } catch { /* storage disabled */ }
  runner.sampleRate = sessionRate;
  function setSampleRate(sr) {
    if (!SR_CHOICES.includes(sr) || sr === sessionRate) return;
    sessionRate = sr;
    runner.sampleRate = sr;
    try { localStorage.setItem(SR_KEY, String(sr)); } catch { /* storage disabled */ }
    refreshSourceInfo();          // re-evaluate every Source's rate-mismatch warning
    markDirty();                  // generators now render at a new rate → mark all stale
    scheduleAutoRender();
  }
  // Spectral (PVOC) analysis settings: the points and overlap every analysis in
  // the patch is made at (see data/pvoc.js). A patch-level setting — saved with
  // the patch, restored by undo — so changing it restales every result, like a
  // new sample rate does.
  function setSpectral(v) {
    let changed;
    try { changed = setPvoc({ ...getPvoc(), ...v }); }
    catch (e) { logError('error: ' + e.message); return false; }
    if (!changed) return false;
    log(`spectral analysis: ${pvocLabel()} (${pvocResolution(getPvoc(), sessionRate)})`);
    markDirty();
    scheduleAutoRender();
    return true;
  }
  const spectralMenu = () => {
    const cur = getPvoc();
    return [
      { group: 'Points' },
      ...POINTS_CHOICES.map((n) => ({ label: `${n}${n === 1024 ? ' (default)' : ''}`, checked: cur.points === n, action: () => setSpectral({ points: n }) })),
      { sep: true },
      { group: 'Overlap' },
      ...OVERLAP_CHOICES.map((o) => ({ label: `${o}${o === 3 ? ' (default)' : ''}`, checked: cur.overlap === o, action: () => setSpectral({ overlap: o }) })),
      { sep: true },
      { label: 'Reset', disabled: isDefaultPvoc(), action: () => setSpectral({ points: 1024, overlap: 3 }) },
    ];
  };
  // Source windows register a callback here so their ⓘ readout/warning updates
  // live when the session rate changes (not only when a new file is loaded).
  const sourceInfoHooks = new Set();
  const refreshSourceInfo = () => { for (const fn of sourceInfoHooks) { try { fn(); } catch {} } };

  // ---- audio helpers --------------------------------------------------------
  // A Play/Stop button + Loop toggle, a view over the shared `player`. getWav() is
  // read at press time so the latest rendered/loaded audio is what plays. The
  // button label tracks the shared voice, so it flips to ■ Stop when this node's
  // audio is played from elsewhere (e.g. the waveform editor) and back to ▶ Play
  // when playback stops or moves to another node.
  function makeTransport(getWav) {
    let loop = false;
    // Both labels are stacked in the button so its box is always sized to the
    // wider of the two ('■ Stop' vs '▶ Play' differ in proportional fonts); only
    // the visibility flips on play/stop, so the button — and the node — never
    // reflow when the transport state changes.
    const playBtn = el('button', { class: 'secondary transport-play', type: 'button', disabled: true },
      el('span', { textContent: '▶ Play' }), el('span', { textContent: '■ Stop' }));
    const loopBtn = el('button', { class: 'secondary', type: 'button', textContent: '⟳ Loop', title: 'Loop playback' });
    const mine = () => player.isPlaying(getWav());
    const sync = () => { playBtn.classList.toggle('playing', mine()); };
    const off = player.on(sync);
    const stop = () => { if (mine()) player.stop(); };
    const play = async () => {
      const wav = getWav(); if (!wav) return;
      const buffer = wavToAudioBuffer(wav, audioCtx);
      await player.play({ token: wav, buffer, sampleRate: buffer.sampleRate, length: buffer.length, loop, origin: 'node' });
    };
    playBtn.onclick = () => { if (mine()) player.stop(); else play(); };
    loopBtn.onclick = () => { loop = !loop; loopBtn.classList.toggle('on', loop); if (mine()) player.setLoop(loop); };
    return { wrap: el('span', {}, playBtn, loopBtn), setEnabled: (on) => { playBtn.disabled = !on; if (!on) stop(); }, stop, dispose: off, play };
  }
  // A bank (a multi-output effect's files, or a Gather's collection) has no single
  // waveform, so it renders as a file list: each sound plays, saves and drags on
  // its own. Used by every node that can hold a bank — the Output window and the
  // bank-producing nodes themselves — so a file is reachable wherever it is made.
  // Hidden until a run produces a bank, so those nodes stay compact until then.
  function makeBankList(getLabel = () => '') {
    const wrap = el('div', { class: 'bank-list', style: 'display:none;max-height:220px;overflow:auto;margin:4px 0' });
    let off = null;   // player 'change' listener for the item ▶/■ labels
    const render = (res) => {
      wrap.innerHTML = '';
      const rows = [];
      res.outputs.forEach((bytes, i) => {
        const name = res.names?.[i] || `out${i + 1}.wav`;
        const pb = el('button', { class: 'secondary', type: 'button', textContent: '▶', title: 'Play ' + name });
        pb.onclick = () => {
          if (player.isPlaying(bytes)) { player.stop(); return; }
          const buffer = wavToAudioBuffer(bytes, audioCtx);
          player.play({ token: bytes, buffer, sampleRate: buffer.sampleRate, length: buffer.length, origin: 'node' });
        };
        const row = el('div', { style: 'display:flex;gap:6px;align-items:center;margin:2px 0' }, pb,
          el('span', { style: 'flex:1;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', textContent: name }));
        if (canSaveFile()) {
          const sb = el('button', { class: 'secondary', type: 'button', textContent: '↓', title: 'Save ' + name });
          sb.onclick = () => saveWav(bytes, name);
          row.appendChild(sb);
        }
        // The bank item's own drag handle. The label prefixes the node's name so a
        // dragged-out file says which bank it came from, e.g. "partition-band3".
        const stem = () => { const l = getLabel(); return l ? `${l}-${name.replace(/\.wav$/i, '')}` : name; };
        const dh = makeDragHandle({ getWav: () => bytes, getName: stem },
          { class: 'gwin-drag bank-drag', title: `Drag "${name}" onto the desktop to make a Source — or out to your desktop / Finder` });
        dh.disabled = false;
        row.appendChild(dh);
        rows.push({ pb, bytes });
        wrap.appendChild(row);
      });
      if (canSaveFile() && res.outputs.length > 1) {
        const all = el('button', { class: 'secondary', type: 'button', textContent: '↓ Save all' });
        // slight stagger — browsers throttle rapid multi-downloads
        all.onclick = async () => {
          for (let i = 0; i < res.outputs.length; i++) {
            await saveWav(res.outputs[i], res.names?.[i] || `out${i + 1}.wav`);
            await new Promise((r) => setTimeout(r, 150));
          }
        };
        wrap.appendChild(el('div', { style: 'margin-top:4px' }, all));
      }
      off?.();
      off = player.on(() => { for (const r of rows) r.pb.textContent = player.isPlaying(r.bytes) ? '■' : '▶'; });
      wrap.style.display = '';
    };
    const clear = () => { off?.(); off = null; wrap.innerHTML = ''; wrap.style.display = 'none'; };
    return { el: wrap, render, clear, dispose: () => off?.() };
  }
  // Mid-chain nodes (effects, Raw process, PVOC Resynthesise) don't show a
  // waveform or a transport, but the runner computes their audio on the way to
  // the Output — so keep it, and any stage of a chain can be dragged out, not
  // only the end. Held in memory only: never serialized (see serializeNode), and
  // replaced by that node's next run. `dragOut` for makeWindow comes back.
  function retainRenderedAudio(n, label) {
    n.setPreviewWav = (wav) => { if (!wav) return; n.previewWav = wav; n.setDraggable(true); };
    return { getWav: () => n.previewWav, getName: () => n.name || label };
  }
  // Click a node's mini waveform to pop open the full-screen navigator. getWav()
  // is read at open time so the latest rendered/loaded audio is shown.
  function attachWaveZoom(cvs, getWav, getName, onCrop = null, getCache = null) {
    const nameOf = typeof getName === 'function' ? getName : () => getName;
    waveScopes.push({ cvs, getWav, getCache });   // re-rendered on theme change; animated during playback
    cvs.style.cursor = 'zoom-in';
    cvs.addEventListener('click', (e) => {
      e.stopPropagation();   // don't trigger the window roll-up shade
      const wav = getWav();
      if (wav) openWaveformEditor({ wav, audioCtx, name: nameOf(), onPromote: promoteToSource, onCrop, player });
    });
  }
  // Drop a region (selection or whole sound) from the waveform editor into a new
  // Source node, so it stays in the patch instead of round-tripping via a file.
  function promoteToSource(wav, name) {
    const n = spawnSource();
    n.setWav(wav, name || 'region');
  }

  // ---- full-screen envelope editor ------------------------------------------
  // The node windows' inline ∿ graphs are ~120px tall over a blank grid, which is
  // no way to place a breakpoint against the sound it's shaping. openBpfEditor
  // shows every envelope in the patch full-screen over a waveform of the user's
  // choosing; these two builders are what it reads the patch through.
  //
  // envRefreshers holds the live inline editors, keyed exactly as the full-screen
  // view keys its entries, so an edit made there redraws the node window sitting
  // behind it. Rows register as they're built; a removed node drops its set.
  const envRefreshers = new Map();   // 'nodeId:param' -> () => void
  const envKey = (nodeId, param) => `${nodeId}:${param}`;
  const registerEnv = (nodeId, param, refresh) => { if (refresh) envRefreshers.set(envKey(nodeId, param), refresh); };
  const dropEnvs = (nodeId) => {
    for (const k of [...envRefreshers.keys()]) if (k.slice(0, k.lastIndexOf(':')) === nodeId) envRefreshers.delete(k);
  };
  // A window's display name, as the View menu shows it.
  const labelOf = (n) => (n.name ? `${n.name} (${titleOf(n)})` : titleOf(n));
  // Which parameter list a node's inline envelopes are named against.
  const envParams = (n) => (n.type === 'transform' ? (byId[n.effectId]?.params || [])
    : n.type === 'generator' ? (genById[n.genId]?.params || [])
    : isCodeNode(n) ? (n.params || [])
    : SPATIAL_TYPES.has(n.type) ? (n.spatialParams || []) : []);

  // What a Breakpoint window is cabled to: the parameter(s) it modulates, so its
  // sidebar entry reads "Filter · Cutoff (Hz)" rather than a nameless "envelope".
  // Resolved live from the edges (not stored on the node), so it stays right when
  // a breakpoint is re-cabled or fans out to several params. Each target carries
  // the param spec + owning node so a single-target breakpoint can borrow the
  // real range — the same span the runner denormalises against (_gatherBrk).
  function brkTargets(nodeId) {
    const out = [];
    for (const e of patch.edges) {
      if (e.from.node !== nodeId) continue;
      const tn = patch.nodes.get(e.to.node);
      if (!tn) continue;
      const name = e.to.port.replace(/^param:/, '');
      const p = envParams(tn).find((q) => q.name === name);
      out.push({ node: tn, p, label: `${titleOf(tn)} · ${p?.label || name}` });
    }
    return out;
  }

  // Every envelope in the patch: the standalone Breakpoint windows plus the
  // inline per-parameter ones. The sidebar groups rows under the node being
  // MODULATED, so a single-target Breakpoint files under its target node with
  // the param as its row label; only a fanned-out or uncabled one falls back to
  // its own window name. Entries are re-ordered below so same-group rows stay
  // adjacent regardless of where the windows sit in the patch.
  // What a CDP generator's normalised envelopes resolve against in the runner
  // (graph.js: genDuration) — its own length, not the rendered sound's, which for
  // synfilt includes the filter ring-out. Other nodes: the editor's backdrop.
  const normDurFor = (node) => (node?.type === 'generator' && genById[node.genId]
    ? () => genDuration(genById[node.genId], node.state?.values, node.data) : undefined);
  function listEnvelopes() {
    const out = [];
    for (const n of patch.nodes.values()) {
      if (n.type === 'breakpoint') {
        const targets = brkTargets(n.id);
        // One target → borrow its range so "y val" shows real units. Many (or
        // none) → auto-fit, since there's no single range to denormalise against.
        const one = targets.length === 1 ? targets[0] : null;
        out.push({
          id: envKey(n.id, 'bp'),
          nodeId: one ? one.node.id : n.id,
          nodeLabel: one ? labelOf(one.node) : labelOf(n),
          // Append the window's name only when the user actually renamed it —
          // a fresh Breakpoint is auto-named after the param it's cabled to.
          paramLabel: one ? (one.p?.label || one.label)
            + (n.name && n.name !== (one.p?.label || one.label) ? ` — ${n.name}` : '')
            : targets.length ? targets.map((t) => t.label).join(', ') : 'envelope',
          range: one && one.p ? () => paramRange(one.p, one.node.state.values, { unlocked: !!one.node.state.unlocked }) : null,
          normDur: one ? normDurFor(one.node) : undefined,
          get: () => n.bp, set: (e) => { n.bp = e; },
          onChange: () => { markDirty(); envRefreshers.get(envKey(n.id, 'bp'))?.(); },
        });
        continue;
      }
      if (!n.state?.envs) continue;
      for (const p of envParams(n)) {
        if (!n.state.envs[p.name]) continue;
        out.push({
          id: envKey(n.id, p.name), nodeId: n.id, nodeLabel: labelOf(n), paramLabel: p.label || p.name,
          // The same span paramRow's envRange() and graph.js's envParam() resolve
          // against — all three must agree, or a 0–1 curve is drawn against one
          // range and rendered against another.
          range: () => paramRange(p, n.state.values, { unlocked: !!n.state.unlocked }),
          normDur: normDurFor(n),
          get: () => n.state.envs[p.name], set: (e) => { n.state.envs[p.name] = e; },
          onChange: () => { markDirty(); envRefreshers.get(envKey(n.id, p.name))?.(); },
        });
      }
    }
    // Cluster by group (first-appearance order): a Breakpoint filed under its
    // target must sit next to that node's inline envelopes, wherever the
    // windows happen to live in the patch.
    const groups = new Map();   // nodeId -> entries, insertion-ordered
    for (const e of out) {
      if (!groups.has(e.nodeId)) groups.set(e.nodeId, []);
      groups.get(e.nodeId).push(e);
    }
    return [...groups.values()].flat();
  }
  // Every sound the patch is currently holding, as backdrop candidates. Read
  // through a getter so re-picking one after a Run shows the fresh audio.
  const soundOf = (n) => (n.type === 'source' ? n.source?.wav : (n.wav || n.result || n.previewWav)) || null;
  function listSounds() {
    const out = [];
    for (const n of patch.nodes.values()) {
      if (!soundOf(n)) continue;
      const file = n.type === 'source' && n.source?.name ? ` — ${n.source.name}` : '';
      out.push({ id: n.id, label: labelOf(n) + file, getWav: () => soundOf(n) });
    }
    return out;
  }
  function openEnvelopeEditor(focusId = null) {
    const envelopes = listEnvelopes();
    if (!envelopes.length) {
      log('no envelopes yet — switch on ∿ for a parameter, or add a Breakpoint window');
      return;
    }
    openBpfEditor({
      envelopes, sounds: listSounds(), focusId, player, audioCtx,
      // Contour extraction from the chosen backdrop's WAV, into the active
      // envelope. Each returns [[tSec, value], …] in real seconds:
      //   amplitude — CDP `envel extract`, value 0–1 (normalised)
      //   pitch     — CDP `repitch getpitch`, value in Hz (real); [] when the
      //               material isn't pitched (a valid answer, not an error)
      onExtract: (wav, opts) => extractEnvelope(cdp, wav, opts),
      onPitch: (wav) => getPitch(cdp, wav),
      // (The ⤳ Warp menu needs no callback — it reshapes points with the pure
      // JS warps in data/bpf-warp.js, no CDP involved.)
      // Render the patch's Output with the current envelopes so the editor can
      // audition the processed result. Envelope edits fire markDirty (via each
      // entry's onChange), which makes the Output stale — so this re-runs only
      // when something changed and returns the cached result otherwise. A bank
      // Output has no single WAV to audition (returns null).
      onRender: async () => {
        const o = activeOutput();
        if (!o) return null;
        if (o.upToDate() && o.result) return o.result;
        return (await o.run()) || null;
      },
    });
  }
  async function saveWav(wav, name = wavFileName()) {
    if (!wav) return;
    const saved = await saveWavFile(wav, name);   // actual name (picker may rename); null = cancelled
    if (saved) log('saved ' + saved + ' (' + wav.length + ' bytes)');
  }
  async function genTone(freq, dur) {
    const r = await cdp.run('synth', ['wave', '1', '/t.wav', String(sessionRate), '1', String(dur), String(freq), '-a0.8'], { outputs: ['/t.wav'] });
    if (r.exitCode !== 0) throw new Error('synth failed: ' + (r.stderr || r.stdout));
    return r.outputs['/t.wav'];
  }
  function genPulses(freq, dur) {
    const sr = sessionRate, N = Math.floor(sr * dur), a = new Float32Array(N);
    const gap = Math.floor(sr * 0.22), glen = Math.floor(sr * 0.12);
    for (let s = 0; s + glen < N; s += gap)
      for (let i = 0; i < glen; i++) a[s + i] = 0.7 * Math.sin((2 * Math.PI * freq * i) / sr) * Math.sin((Math.PI * i) / glen);
    return encodeWav({ sampleRate: sr, channelData: [a] });
  }
  async function fileToWav(f) {
    let bytes = new Uint8Array(await f.arrayBuffer());
    const tag = String.fromCharCode(...bytes.slice(0, 4));
    if (tag !== 'RIFF' && tag !== 'FORM') {
      const { audioBufferToWav } = await import('cdp-wasm/wav');
      bytes = audioBufferToWav(await audioCtx.decodeAudioData(bytes.buffer.slice(0)));
    }
    return bytes;
  }

  // ---- cable layer ----------------------------------------------------------
  const portCenter = (portEl) => {
    const p = portEl.getBoundingClientRect(), d = canvas.getBoundingClientRect();
    // getBoundingClientRect is in screen px (scaled); /zoom → unscaled canvas units.
    return { x: (p.left - d.left + p.width / 2) / zoom, y: (p.top - d.top + p.height / 2) / zoom };
  };
  const cablePathD = (a, b) => {
    const dx = Math.max(40, Math.abs(b.x - a.x) * 0.5);
    return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
  };
  function drawEdge(e) {
    if (edgeScope(e) !== viewScope) return;   // another level's cable: hidden, nothing to measure
    const fEl = node(e.from.node)?.portEl[e.from.port];
    const tEl = node(e.to.node)?.portEl[e.to.port];
    if (!fEl || !tEl) return;
    e.pathEl.setAttribute('d', cablePathD(portCenter(fEl), portCenter(tEl)));
  }
  const updateCablesFor = (id) => { for (const e of patch.edges) if (e.from.node === id || e.to.node === id) drawEdge(e); };
  const redrawAll = () => { for (const e of patch.edges) drawEdge(e); };
  addEventListener('resize', redrawAll);

  // Auto-arrange: lay the graph out as a left-to-right layered DAG (see
  // layoutGraph) using each window's measured size. A wide chain extends past the
  // viewport, so we grow the (scrollable) canvas to fit and scroll back to the
  // start rather than clamping nodes off-screen. Used when loading a recipe and
  // from Edit ▸ Arrange nodes.
  function applyAutoLayout({ scroll = true } = {}) {
    const nodes = scopeNodes().filter((n) => n.type !== 'log' && n.el);
    if (!nodes.length) return;
    const size = (n) => ({ w: n.el.offsetWidth || 220, h: n.el.offsetHeight || 120 });
    const pos = layoutGraph(nodes.map((n) => ({ id: n.id, ...size(n) })), patch.edges.filter((e) => edgeScope(e) === viewScope));
    for (const n of nodes) {
      const p = pos.get(n.id); if (!p) continue;
      const x = Math.max(4, Math.round(p.x)), y = Math.max(4, Math.round(p.y));
      n.x = x; n.y = y; n.el.style.left = x + 'px'; n.el.style.top = y + 'px';
    }
    growCanvas(); redrawAll(); persist();
    if (scroll) desktop.scrollTo({ left: 0, top: 0, behavior: 'smooth' });
  }

  // How to fix a type-mismatched connection, or '' — shown in the log when a drag
  // fails, and returned to programmatic callers (connectByRef) with their error.
  function connectHint(from, to, reason) {
    if (!reason.startsWith('type mismatch')) return '';
    const fk = portKind(node(from.node), from.port), tk = portKind(node(to.node), to.port);
    if (fk === 'audio' && tk === 'spectral') return 'hint: double-click the ◇ input for a PVOC Analyse node';
    if (fk === 'spectral' && tk === 'audio') return 'hint: double-click the ◇ output for a PVOC Resynthesise node';
    if (fk === 'bank' && tk === 'audio') return 'hint: insert a Pick node (Process ▸ Control) to take one sound from the bank';
    if (fk === 'audio' && tk === 'bank') return 'hint: insert a Gather node (Process ▸ Control) to collect sounds into a bank';
    return '';
  }
  function addEdge(from, to) {
    const v = validateConnection(patch, from, to);
    if (!v.ok) {
      log('cannot connect: ' + v.reason);
      const hint = connectHint(from, to, v.reason);
      if (hint) log(hint);
      return false;
    }
    const kind = portKind(node(from.node), from.port);
    const path = document.createElementNS(SVGNS, 'path');
    path.setAttribute('class', 'cable' + (kind !== 'audio' ? ' ' + kind : '')); // spectral / breakpoint styling
    const e = { id: 'e' + (++patch.seq), from, to, pathEl: path };
    if (edgeScope(e) !== viewScope) path.style.display = 'none';   // laid on a level that isn't on screen
    path.addEventListener('click', () => removeEdge(e));
    path.addEventListener('mouseenter', () => showInsertFor(e));
    path.addEventListener('mousemove', () => showInsertFor(e));
    path.addEventListener('mouseleave', hideInsertSoon);
    cablesSvg.appendChild(path);
    patch.edges.push(e);
    node(from.node).portEl[from.port].classList.add('full');
    node(to.node).portEl[to.port].classList.add('full');
    if (to.port.startsWith('param:')) node(to.node).setParamDriven?.(to.port, true);
    drawEdge(e); markDirty();
    return true;
  }
  function removeEdge(e) {
    if (hoverEdge === e) hideInsertNow();
    e.pathEl.remove();
    patch.edges = patch.edges.filter((x) => x !== e);
    if (e.to.port.startsWith('param:')) node(e.to.node)?.setParamDriven?.(e.to.port, false);
    markDirty();
    // clear "full" marks if the ports now have no cables
    for (const end of [e.from, e.to]) {
      const used = patch.edges.some((x) => (x.from.node === end.node && x.from.port === end.port) || (x.to.node === end.node && x.to.port === end.port));
      if (!used) node(end.node)?.portEl[end.port]?.classList.remove('full');
    }
  }

  // The patch's main sink: the primary 'out', else the first Output window.
  // Outputs live on the main patch only, so inside a sub-patcher there is none.
  const mainOutput = () => (viewScope != null ? null : node('out') || [...patch.nodes.values()].find((x) => x.type === 'output'));

  // Routes an output straight to the main Output, replacing whatever that Output
  // was previously fed — a quick "send this to the speakers". Reached by
  // double-click only when no neighbour will take the cable (see below).
  function connectOutToMain(n, port) {
    const out = mainOutput();
    if (!out) { log('no Output window to connect to'); return; }
    if (n.id === out.id) return;
    const from = { node: n.id, port: port.name };
    const to = { node: out.id, port: out.inPorts?.[0]?.name || 'in' };
    if (!portAccepts(out, to.port, port.kind)) {
      log(`cannot connect: type mismatch (${port.kind} → ${portKind(out, to.port)})`);
      if (port.kind === 'spectral') log('hint: insert a PVOC Resynthesise node (Process ▸ Spectral I/O)');
      return;
    }
    const cur = inEdges(patch, to.node, to.port);
    if (cur.length === 1 && cur[0].from.node === from.node && cur[0].from.port === from.port) return;   // already the sole feed
    for (const e of cur) removeEdge(e);   // replace the Output's current source(s)
    addEdge(from, to);
  }

  // How much a window being off the output's row counts against it, per pixel,
  // relative to horizontal distance. Below 1 ⇒ horizontal leads.
  const VERT_WEIGHT = 0.5;

  // Double-clicking an output port cables it onward to the neighbouring window
  // that will take it — the next step in the chain — rather than jumping to the
  // far end of the patch. Sinks must lie to the right of the socket, the way a
  // patch reads.
  //
  // "Nearest" can't be plain distance: windows differ hugely in height (a Source
  // is a couple of rows, an effect with a dozen params is tall), so the vertical
  // figure that matters is not how far the sockets are apart but how far the
  // *window* misses the output's height — a tall window level with the socket
  // misses by nothing, whichever of its sockets you measure.
  //
  // Patches read left to right, so the horizontal gap leads and that vertical
  // miss is a discount on it, weighted below 1 (VERT_WEIGHT). A window level
  // with the output still beats an equidistant one stacked above or below, but
  // a clearly closer window wins even a little off the row. The *window* is
  // scored first; only then is a socket chosen within it.
  //
  // Falls back to the main Output when nothing adjacent can take the cable, so
  // "double-click to send to the speakers" still works in a one-node patch.
  function connectOutToNeighbour(n, port) {
    const src = portCenter(n.portEl[port.name]);
    const from = { node: n.id, port: port.name };
    const byWin = new Map();
    for (const m of patch.nodes.values()) {
      if (m === n || !m.el || !inScope(m)) continue;
      const top = m.y, bottom = m.y + m.el.offsetHeight;   // canvas units, like portCenter
      const miss = Math.max(top - src.y, src.y - bottom, 0);   // 0 ⇒ the window spans the socket
      for (const p of [...(m.inPorts || []), ...(m.paramPorts || [])]) {
        const pe = m.portEl?.[p.name];
        if (!pe) continue;
        const c = portCenter(pe);
        if (c.x <= src.x) continue;   // must lie to the right of the output
        if (!validateConnection(patch, from, { node: m.id, port: p.name }).ok) continue;
        const w = byWin.get(m.id) || { miss, gap: Infinity, ports: [] };
        w.gap = Math.min(w.gap, c.x - src.x);
        w.ports.push({ to: { node: m.id, port: p.name }, used: inEdges(patch, m.id, p.name).length ? 1 : 0, dy: Math.abs(c.y - src.y) });
        byWin.set(m.id, w);
      }
    }
    const score = (w) => w.gap + w.miss * VERT_WEIGHT;
    const win = [...byWin.values()].sort((a, b) => score(a) - score(b))[0];
    if (win) {
      // Within the chosen window: a socket nothing feeds yet wins (so a second
      // source lands on a Mix's free input, not stacked on the first), then the
      // one closest to the output's own height.
      const pick = win.ports.sort((a, b) => a.used - b.used || a.dy - b.dy)[0];
      // The main Output keeps its "replace what's playing" reading — otherwise
      // this and shift-double-click would be the same gesture whenever the
      // Output happens to be the neighbour.
      if (pick.to.node === mainOutput()?.id) connectOutToMain(n, port);
      else addEdge(from, pick.to);
      return;
    }
    const out = mainOutput();
    if (out && out.id !== n.id && portAccepts(out, out.inPorts?.[0]?.name || 'in', port.kind)) { connectOutToMain(n, port); return; }
    // A spectral (◇) output has nowhere to go but another spectral socket, and
    // an Output never takes one — so rather than leave the diamond dangling,
    // build the bridge back to the time domain and carry on from there. Only
    // while the socket is empty: otherwise a second double-click, which can't
    // re-use the cable it already laid, would spawn a second Resynthesise.
    if (port.kind === 'spectral' && !patch.edges.some((e) => e.from.node === n.id && e.from.port === port.name)) {
      createPvocResynthFor(n, port); return;
    }
    log(`no free ${port.kind} input to the right`);
    if (port.kind === 'spectral') log('hint: insert a PVOC Resynthesise node (Process ▸ Spectral I/O)');
  }

  // The mirror of connectOutToNeighbour, for a node that has just been dropped
  // *ahead* of something: find the nearest window to the left whose output this
  // input takes and cable it in. Same scoring — the horizontal gap leads, and
  // missing the socket's row is a discount on it at VERT_WEIGHT per pixel.
  // Returns whether a cable was laid.
  function connectInFromNeighbour(n, port) {
    const pe0 = n.portEl?.[port.name];
    if (!pe0) return false;
    const dst = portCenter(pe0);
    const to = { node: n.id, port: port.name };
    let best = null;
    for (const m of patch.nodes.values()) {
      if (m === n || !m.el || !inScope(m)) continue;
      for (const op of outPortsOf(m)) {
        const pe = m.portEl?.[op.name];
        if (!pe) continue;
        const c = portCenter(pe);
        if (c.x >= dst.x) continue;   // must lie to the left of the input
        const from = { node: m.id, port: op.name };
        if (!validateConnection(patch, from, to).ok) continue;
        const miss = Math.max(m.y - dst.y, dst.y - (m.y + m.el.offsetHeight), 0);
        const s = (dst.x - c.x) + miss * VERT_WEIGHT;
        if (!best || s < best.s) best = { s, from };
      }
    }
    if (best) addEdge(best.from, to);
    return !!best;
  }

  // The other half of the double-click vocabulary: where double-clicking an
  // output cables it *onward*, double-clicking an input pulls the neighbouring
  // window to its left *in* — the previous step in the chain. Same scoring, so
  // the two gestures agree about which windows are adjacent; meeting in the
  // middle from both ends lands on the same cable.
  //
  // Where a socket's kind has a node that makes its signal, an empty one with
  // nothing to the left spawns that node ready-cabled rather than only logging.
  function connectInFromNeighbourGesture(n, port) {
    const target = { node: n.id, port: port.name };
    // A circle keeps its "give me an envelope" reading: double-clicking one is
    // how you get a *fresh* Breakpoint for that parameter, and an existing one
    // can already be fanned out to as many params as you like by hand.
    if (port.kind === 'breakpoint') { createBreakpointFor(target); return; }
    if (connectInFromNeighbour(n, port)) return;
    // Nothing spectral to the left ⇒ build the bridge into the spectral domain
    // (this also no-ops on a ◇ input that is already fed).
    if (port.kind === 'spectral') { createPvocAnalyseFor(target); return; }
    log(`no free ${port.kind} output to the left`);
  }

  // The window (if any) that a node of n's size would land on at (x, y).
  function clashAt(n, x, y) {
    const w = n.el?.offsetWidth || 200, h = n.el?.offsetHeight || 120;
    return [...patch.nodes.values()].find((m) => m !== n && m.el && inScope(m)
      && x < m.x + m.el.offsetWidth + 12 && m.x < x + w + 12
      && y < m.y + m.el.offsetHeight + 12 && m.y < y + h + 12);
  }
  // Drop a freshly spawned node at (x, y) in canvas units, sliding it clear of
  // any window already sitting there so it doesn't land on top of one.
  function placeNode(n, x, y) {
    x = Math.max(4, Math.round(x)); y = Math.max(4, Math.round(y));
    for (let i = 0; i < 8; i++) {
      const clash = clashAt(n, x, y);
      if (!clash) break;
      y = clash.y + clash.el.offsetHeight + 16;   // tuck under whatever is in the way
    }
    n.x = x; n.y = y; n.el.style.left = x + 'px'; n.el.style.top = y + 'px';
    growCanvas();
  }

  // Spectral cables carry PVOC analysis frames, not audio, so a diamond socket
  // only ever meets another diamond — the sound has to cross into (and back out
  // of) the spectral domain through a PVOC node. Double-clicking a diamond with
  // no spectral neighbour to take it therefore spawns that bridge, already
  // cabled, instead of just logging a hint: an Analyse ahead of an empty
  // spectral input, a Resynthesise after a spectral output.

  // Empty ◇ input: cable in the nearest spectral source to the left if there is
  // one, else spawn the PVOC Analyse that makes one — and feed *that* from the
  // nearest sound, so a single double-click finishes the conversion.
  function createPvocAnalyseFor(target) {
    const host = node(target.node);
    if (!host || inEdge(patch, target.node, target.port)) return;
    const port = host.inPorts?.find((p) => p.name === target.port);
    if (!port || connectInFromNeighbour(host, port)) return;   // an adjacent spectral node took it
    const an = spawnPvoc('anal');
    // Ahead of the window it feeds, so the cable reads left to right like the
    // rest of the patch. When that gap is taken — commonly by the very sound we
    // are about to analyse — go beneath the host instead rather than sliding
    // down past it: that keeps the Analyse to the *right* of the sound, which is
    // what lets it pick the sound up below.
    const left = host.x - (an.el?.offsetWidth || 200) - 40;
    if (left >= 4 && !clashAt(an, left, host.y)) placeNode(an, left, host.y);
    else placeNode(an, host.x, host.y + (host.el?.offsetHeight || 120) + 16);
    // ports need a layout pass before the cables can be drawn to them
    requestAnimationFrame(() => {
      if (!patch.nodes.has(an.id)) return;   // closed again before the cables were drawn
      addEdge({ node: an.id, port: 'out' }, target);
      connectInFromNeighbour(an, an.inPorts[0]);   // pick up a sound sitting to its left
      persist();
    });
  }

  // ◇ output with nothing spectral to its right: spawn the PVOC Resynthesise
  // that ends the spectral chain, then let the ordinary double-click gesture
  // carry its audio onward (to a neighbour, or the main Output).
  function createPvocResynthFor(n, port) {
    const re = spawnPvoc('synth');
    placeNode(re, n.x + (n.el?.offsetWidth || 220) + 40, n.y);
    requestAnimationFrame(() => {
      if (!patch.nodes.has(re.id)) return;   // closed again before the cables were drawn
      if (addEdge({ node: n.id, port: port.name }, { node: re.id, port: 'in' })) {
        connectOutToNeighbour(re, re.outPort);
      }
      persist();
    });
  }

  // Shift-double-clicking an output port *mixes* it into the main Output instead
  // of replacing what's there. Audio inputs take any number of cables (the
  // runner sums them implicitly), so this just lays another cable — no Mix node
  // is spliced. Use an explicit Mix node when per-source gains are wanted.
  function mixIntoMain(n, port) {
    const out = mainOutput();
    if (!out) { log('no Output window to connect to'); return; }
    if (n.id === out.id) return;
    const to = { node: out.id, port: out.inPorts?.[0]?.name || 'in' };
    if (port.kind !== 'audio' || !portAccepts(out, to.port, 'audio')) {
      log('Shift-double-click mixes audio outputs only');
      return;
    }
    addEdge({ node: n.id, port: port.name }, to);   // dupes/cycles refused by validateConnection
  }

  // ---- insert-a-process-on-a-cable affordance -------------------------------
  // Hovering a cable shows a + at its midpoint; clicking it opens the palette
  // filtered to processes matching that cable's domain, and the chosen process
  // is spliced in between the two nodes.
  let hoverEdge = null, insertHideT = null;
  const insertBtn = el('button', { class: 'cable-insert', type: 'button', textContent: '+', title: 'Insert a process here' });
  insertBtn.style.display = 'none';
  content.appendChild(insertBtn);   // positioned in canvas units (cable midpoint), scales with zoom
  function showInsertFor(e) {
    const kind = portKind(node(e.from.node), e.from.port);
    if (kind !== 'audio' && kind !== 'spectral') return;   // only signal cables, not control
    clearTimeout(insertHideT);
    hoverEdge = e;
    const mid = e.pathEl.getPointAtLength(e.pathEl.getTotalLength() / 2);
    insertBtn.style.left = mid.x + 'px'; insertBtn.style.top = mid.y + 'px';
    insertBtn.style.display = '';
  }
  function hideInsertSoon() { clearTimeout(insertHideT); insertHideT = setTimeout(hideInsertNow, 180); }
  // No grace period: used when the cable itself goes away, which fires no
  // mouseleave (the path is simply gone), so the + would hover over nothing —
  // and clicking it would splice into a deleted edge.
  function hideInsertNow() { clearTimeout(insertHideT); insertBtn.style.display = 'none'; hoverEdge = null; }
  insertBtn.addEventListener('mouseenter', () => clearTimeout(insertHideT));
  insertBtn.addEventListener('mouseleave', hideInsertSoon);
  insertBtn.addEventListener('click', () => { if (hoverEdge) openInsertPalette(hoverEdge); });

  // Drag a new cable from a port socket.
  function startCableDrag(ev, portEl) {
    if (ev.button !== 0) return;  // only the primary button drags a cable
    ev.preventDefault(); ev.stopPropagation();
    const dir = portEl.dataset.dir, kind = portEl.dataset.kind;
    const from = { node: portEl.dataset.node, port: portEl.dataset.port };
    const start = portCenter(portEl);
    const downXY = { x: ev.clientX, y: ev.clientY };
    let moved = false;
    const rubber = document.createElementNS(SVGNS, 'path');
    rubber.setAttribute('class', 'cable rubber'); cablesSvg.appendChild(rubber);
    let hovered = null;
    const ptIn = (e) => { const d = canvas.getBoundingClientRect(); return { x: (e.clientX - d.left) / zoom, y: (e.clientY - d.top) / zoom }; };
    const onMove = (e) => {
      if (Math.abs(e.clientX - downXY.x) + Math.abs(e.clientY - downXY.y) > 4) moved = true;
      const p = ptIn(e);
      rubber.setAttribute('d', dir === 'out' ? cablePathD(start, p) : cablePathD(p, start));
      if (hovered) { hovered.classList.remove('compatible', 'bad'); hovered = null; }
      const tgt = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.gport');
      if (tgt && tgt !== portEl) {
        hovered = tgt;
        // kind check is accepts-aware: the input end of the prospective cable
        // decides which output kinds it takes (e.g. Output accepts audio or bank)
        const kindOk = dir === 'out'
          ? (tgt.dataset.accepts || tgt.dataset.kind).split(' ').includes(kind)
          : (portEl.dataset.accepts || kind).split(' ').includes(tgt.dataset.kind);
        const ok = tgt.dataset.dir !== dir && kindOk && tgt.dataset.node !== from.node;
        tgt.classList.add(ok ? 'compatible' : 'bad');
      }
    };
    const onUp = (e) => {
      removeEventListener('pointermove', onMove); removeEventListener('pointerup', onUp);
      rubber.remove(); if (hovered) hovered.classList.remove('compatible', 'bad');
      const tgt = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.gport');
      let connected = false;
      if (tgt && tgt.dataset.dir !== dir && tgt.dataset.node !== from.node) {
        const other = { node: tgt.dataset.node, port: tgt.dataset.port };
        if (dir === 'out') addEdge(from, other); else addEdge(other, from);
        connected = true;
      }
    };
    addEventListener('pointermove', onMove); addEventListener('pointerup', onUp);
  }

  // Double-clicking an empty breakpoint (circle) input spawns a Breakpoint
  // envelope window already cabled to it, so you don't have to add + wire one by
  // hand.
  function createBreakpointFor(target) {
    if (!patch.nodes.has(target.node) || inEdge(patch, target.node, target.port)) return;
    const bp = spawnBreakpoint();
    // Name it after the parameter it's being wired to, so its title bar, the View
    // menu and the envelope editor all say what it modulates instead of a
    // generic "Breakpoint" (you can still rename it). The user's own rename wins:
    // only auto-name a freshly spawned, still-unnamed node.
    const host = node(target.node);
    const port = (host?.paramPorts || []).find((pp) => pp.name === target.port);
    if (port && !bp.name) { bp.name = port.label || target.port.replace(/^param:/, ''); applyTitle(bp); }
    // Drop it directly beneath the node it automates (rather than the default
    // top-left cascade, which lands on top of things and gets messy).
    if (host?.el && bp.el) {
      const x = Math.max(0, host.x);
      const y = host.y + host.el.offsetHeight + 16;
      bp.x = x; bp.y = y;
      bp.el.style.left = x + 'px'; bp.el.style.top = y + 'px';
      growCanvas();
    }
    // ports need a layout pass before the cable can be drawn to them
    requestAnimationFrame(() => addEdge({ node: bp.id, port: 'out' }, target));
  }

  // Create a port socket element (registers it on n.portEl, wires cable-drag).
  function makePort(n, port, dir) {
    // Most ports are named after their direction ('in' / 'out'), so spelling the
    // direction out again would read "in · in · audio". Keep it only where the
    // name doesn't already say it ('in2', 'analyse').
    const tip = [port.label || port.name, dir, port.kind].filter((p, i, a) => i === 0 || p !== a[0]).join(' · ');
    const g = el('i', { class: 'gport ' + port.kind, title: tip });
    g.dataset.node = n.id; g.dataset.port = port.name; g.dataset.kind = port.kind; g.dataset.dir = dir;
    g.dataset.accepts = (port.accepts || [port.kind]).join(' ');   // in-ports may take several kinds
    g.addEventListener('pointerdown', (e) => startCableDrag(e, g));
    g.addEventListener('dblclick', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (dir === 'out') {
        (e.shiftKey ? mixIntoMain : connectOutToNeighbour)(n, port);   // shift still goes straight to the Output
      } else {
        connectInFromNeighbourGesture(n, port);   // pull in the neighbour to the left (or spawn what makes it)
      }
    });
    n.portEl[port.name] = g;
    return g;
  }

  // ---- GEM window component -------------------------------------------------
  // spec: { node, title, body(HTMLElement) }. Reads node.inPorts / node.outPort.
  function makeWindow(n, title, body, opts = {}) {
    const close = el('button', { class: 'gwin-close', type: 'button', title: 'Close', textContent: '□' });
    const shade = el('button', { class: 'gwin-shade', type: 'button', title: 'Roll up / down', textContent: '▾' });
    const titleEl = el('span', { class: 'gwin-title' });
    // Optional ? button: opens this node's entry in the manual's Reference. CDP's
    // own usage text — the slide-out panel this button used to toggle — is a click
    // away on the right-click menu (CDP help), where it can still be toggled off.
    // opts.manual: a ? that only opens the node's manual page (manualTarget) —
    // for nodes documented there in full, with no CDP usage text to fall back on.
    const help = opts.help || opts.manual ? el('button', { class: 'gwin-help', type: 'button', title: 'Open this process in the manual', textContent: '?' }) : null;
    // Optional ⠿ handle: drag this node's rendered sound out to the desktop/DAW, or
    // onto the desktop to clone it into a new Source. Lives in the title bar so every
    // node that renders audio offers it in the same place, at no cost in body
    // height — and so it still works on a rolled-up window.
    const drag = opts.dragOut ? makeDragHandle(opts.dragOut) : null;
    n.setDraggable = drag ? (on) => { drag.disabled = !on; } : () => {};
    const bar = el('div', { class: 'gwin-bar' }, close, titleEl, ...(drag ? [drag] : []), ...(help ? [help] : []), shade);
    n.baseTitle = title; n.titleEl = titleEl; applyTitle(n);
    const toggleShade = () => { const on = win.classList.toggle('shaded'); shade.textContent = on ? '▸' : '▾'; updateCablesFor(n.id); persist(); };
    shade.addEventListener('click', (e) => { e.stopPropagation(); toggleShade(); });
    const portsIn = el('div', { class: 'gwin-ports gwin-ports-in' });
    const portsOut = el('div', { class: 'gwin-ports gwin-ports-out' });
    const bodyDiv = el('div', { class: 'gwin-body' }, body);
    const win = el('div', { class: 'gwin' }, bar, bodyDiv, portsIn, portsOut);
    if (help && !opts.help) {
      help.addEventListener('click', (e) => {
        e.stopPropagation();
        const doc = manualTarget(n);
        if (doc) openManual(doc.slug, doc.anchor, doc.mode);
      });
    } else if (help) {
      // CDP's usage text slides out as a panel on the window's right edge (not in
      // the body), so opening it never grows the node vertically. Opened from the
      // right-click menu, and closed from either there or its own ✕ — the ? button
      // no longer toggles it, so the panel has to carry a way out itself.
      const text = el('pre', { class: 'help-text' });
      const shut = el('button', { class: 'gwin-help-close', type: 'button', title: 'Close', textContent: '✕' });
      const panel = el('div', { class: 'gwin-help-panel' }, shut, text);
      win.appendChild(panel);
      let open = false;
      const load = async (force) => {
        if (force || !text.textContent) text.textContent = 'loading…';
        const t = await opts.help();
        if (open) text.textContent = t;
      };
      // Re-fetch on each open so nodes whose program can change (Raw process)
      // stay current; opts.help is memoised, so static nodes resolve instantly.
      const setHelpOpen = (v) => { open = v; win.classList.toggle('help-open', open); if (open) load(false); };
      n.toggleHelpPanel = () => setHelpOpen(!open);
      shut.addEventListener('click', (e) => { e.stopPropagation(); setHelpOpen(false); });
      help.addEventListener('click', async (e) => {
        e.stopPropagation();
        const doc = manualTarget(n);
        // A Raw process can be pointed at a program the docs don't cover; showing
        // CDP's usage beats dumping the reader on the manual's home page.
        if (doc && await manualHasPage(doc.slug)) openManual(doc.slug, doc.anchor, doc.mode);
        else setHelpOpen(true);
      });
      // Live-refresh the open panel when the node's program/mode changes.
      n.refreshHelp = () => { if (open) load(true); };
    }
    win.dataset.node = n.id;
    // The level the window joins: the sub-patcher being filled (spawnInto), else
    // the one on screen. A window spawned onto a hidden level starts hidden.
    if (n.parent === undefined) n.parent = spawnInto !== undefined ? spawnInto : viewScope;
    if (!inScope(n)) win.classList.add('offscope');
    win.style.left = n.x + 'px'; win.style.top = n.y + 'px'; win.style.zIndex = ++zTop;
    n.el = win; n.portEl = {};
    n.portsIn = portsIn; n.portsOut = portsOut;   // kept so nodes with dynamic I/O (Faust) can rebuild ports
    for (const p of n.inPorts || []) portsIn.appendChild(makePort(n, p, 'in'));
    for (const p of outPortsOf(n)) portsOut.appendChild(makePort(n, p, 'out'));
    syncPortHeight(n);
    // A window with resizable content (e.g. the Log) keeps its cables in step.
    new ResizeObserver(() => updateCablesFor(n.id)).observe(win);

    const focus = () => { win.style.zIndex = ++zTop; };
    win.addEventListener('pointerdown', (e) => {
      focus();   // any click raises the window…
      // …but it only becomes the Delete-key target when you click the window
      // chrome (title bar / empty body) — not an inner control — so a stray
      // Delete after pressing a button or tweaking a field can't wipe it.
      if (!e.target.closest('button, input, select, textarea, a, [contenteditable], .gport')) {
        // Touch has no reliable modifier gesture, so it is deliberately
        // single-selection only. Mouse/trackpad keep the full additive model.
        if (e.pointerType === 'touch') setSelection([n.id]);
        else if (e.shiftKey || e.metaKey || e.ctrlKey) toggleSelection(n.id);   // additive: keep the rest
        else if (!selection.has(n.id)) setSelection([n.id]);               // select just this one
        // plain click on an already-selected node keeps the group (so a group drag can start)
        setFocus(n.id);
      }
    }, true);
    bar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;  // right/middle button: let contextmenu open the menu, don't start a drag
      if (e.target.closest('.gwin-close, .gwin-shade, .gwin-help, .gwin-drag')) return;  // let the title-bar buttons get their own click
      focus();
      // Dragging a node outside the current selection collapses to just it; dragging
      // a member of a multi-selection moves the whole group by the same delta.
      if (!selection.has(n.id)) { setSelection([n.id]); setFocus(n.id); }
      const movers = (selection.has(n.id) && selection.size > 1) ? [...selection].map(node).filter((m) => m && m.el) : [n];
      const origin = movers.map((m) => { m.el.style.zIndex = ++zTop; return { m, x: m.x, y: m.y }; });
      const sx = e.clientX, sy = e.clientY;
      bar.setPointerCapture(e.pointerId);
      let abandoned = false;   // a second finger landed: the gesture became a pinch
      const mv = (ev) => {
        if (pinching) abandoned = true;   // and stays abandoned — resuming would jump the node
        if (abandoned) return;
        const dx = (ev.clientX - sx) / zoom, dy = (ev.clientY - sy) / zoom;   // screen px → canvas units
        for (const o of origin) {
          const w = o.m.el;
          const x = clamp(o.x + dx, 0, content.clientWidth - w.offsetWidth), y = clamp(o.y + dy, 4, content.clientHeight - 30);
          o.m.x = x; o.m.y = y; w.style.left = x + 'px'; w.style.top = y + 'px';
          updateCablesFor(o.m.id);
        }
        if (minimap.style.display !== 'none') updateMinimap();
      };
      const up = () => { bar.removeEventListener('pointermove', mv); bar.removeEventListener('pointerup', up); growCanvas(); persist(); };
      bar.addEventListener('pointermove', mv); bar.addEventListener('pointerup', up);
    });
    close.addEventListener('click', () => requestRemove(n));
    bar.addEventListener('dblclick', (e) => { if (e.target.closest('.gwin-close, .gwin-shade, .gwin-help, .gwin-drag')) return; toggleShade(); });
    bar.addEventListener('contextmenu', (e) => { if (e.target.closest('.gwin-close, .gwin-shade, .gwin-help, .gwin-drag')) return; e.preventDefault(); e.stopPropagation(); openNodeMenu(n, e.clientX, e.clientY); });

    content.appendChild(win);
    patch.nodes.set(n.id, n);
    if (n.type !== 'log') { growCanvas(); persist(); }   // node creation is a graph change worth saving
    // ports get their real positions only after layout — draw any cables next frame
    requestAnimationFrame(() => updateCablesFor(n.id));
    return win;
  }

  // cascade: the node is going because the sub-patcher holding it is, so there
  // is no parent left whose ports need re-syncing.
  function removeNode(n, { cascade = false } = {}) {
    if (!patch.nodes.has(n.id)) return;   // already gone with the sub-patcher it was in
    if (n.type === 'subpatch') for (const c of childrenOf(n.id)) removeNode(c, { cascade: true });
    n.transportDispose?.();   // drop the node's player 'change' listener
    n.pedDispose?.();         // stop the partials-editor preview animation + its listener
    n.infoDispose?.();        // unregister a Source's sample-rate info hook
    n.pvocDispose?.();        // drop a PVOC Analyse node's settings-readout listener
    dropEnvs(n.id);           // forget this node's inline envelope editors
    for (const e of patch.edges.filter((x) => x.from.node === n.id || x.to.node === n.id)) removeEdge(e);
    n.el?.remove();
    patch.nodes.delete(n.id);
    if (focusedId === n.id) focusedId = null;
    selection.delete(n.id);   // keep the multi-selection consistent
    // An inlet / outlet taken out of a sub-patcher takes its port (and that
    // port's cables) off the sub-patcher window.
    if (!cascade && (n.type === 'inlet' || n.type === 'outlet')) syncSubPorts(node(n.parent));
    if (viewScope != null && !patch.nodes.has(viewScope)) showScope(null);   // the level on screen went away
    growCanvas();   // recompute (may shrink) the scroll area after a node leaves
    markDirty();
  }

  // Window title: an optional user label, with the node's real name in brackets
  // after it, e.g. "Filter Sweep (BREAKPOINT)". No label → just the real name.
  function applyTitle(n) {
    if (!n.titleEl) return;
    // A name the user gave the window wins; failing that a Source is labelled
    // with the file it holds (n.fileTitle), so a collapsed Source — or one among
    // several — still says which sound it is.
    const label = n.name || n.fileTitle;
    n.titleEl.textContent = label ? `${label} (${n.baseTitle.toUpperCase()})` : n.baseTitle;
    if (label && label.length > 20) n.titleEl.setAttribute('data-tip', label); else n.titleEl.removeAttribute('data-tip');
  }
  // Rename via a modal prompt (right-click the title bar). Empty clears the label.
  async function renameNode(n) {
    const name = await gemPrompt(
      `Rename the <b>${n.baseTitle}</b> window:`, n.name || '',
      { ok: 'Rename', placeholder: n.baseTitle },
    );
    if (name === null) return;                 // cancelled
    n.name = name || '';
    applyTitle(n);
    if (n.type === 'inlet' || n.type === 'outlet') syncSubPorts(node(n.parent));   // the port takes its name
    if (n.id === viewScope || scopePath().includes(n.id)) renderBreadcrumb();
    persist();                                 // a label change is worth saving / undoing
  }

  // Where this node is documented: { slug, anchor, mode }, or null if nothing
  // covers it. The manual's pages are named after CDP programs, so without this a
  // reader has to know that "Shudder" is a mode of `modify` before they can look
  // it up.
  //
  // `mode` asks the Reference to list itself in the vocabulary the node speaks:
  // a catalog effect or generator opens at its own entry among the catalog names,
  // while a Raw process — which addresses CDP directly — opens the whole program
  // page among the program listing. The unresolvable cases (a Raw process pointed
  // at a program the docs don't cover) fall back to the home page inside
  // openManual; the ? button checks first and shows CDP's usage text instead.
  function manualTarget(n) {
    if (n.type === 'transform') {
      const eff = byId[n.effectId];
      return eff ? { slug: `effects/${eff.program}`, anchor: eff.id, mode: 'catalog' } : null;
    }
    if (n.type === 'generator') {
      const gen = genById[n.genId];
      return gen ? { slug: `generators/${gen.program}`, anchor: gen.id, mode: 'catalog' } : null;
    }
    if (n.type === 'rawTransform') return { slug: `effects/${n.raw.program}`, anchor: null, mode: 'program' };
    if (n.type === 'faust') return { slug: 'faust', anchor: null };
    if (n.type === 'csound') return { slug: 'csound', anchor: null };
    if (n.type === 'breakpoint') return { slug: 'guide/breakpoints', anchor: null };
    if (n.type === 'pick' || n.type === 'gather') return { slug: 'guide/banks-and-multichannel', anchor: null };
    if (n.type === 'pvocAnalyse' || n.type === 'pvocResynth') return { slug: 'guide/spectral-pvoc', anchor: null };
    if (n.type === 'subpatch' || n.type === 'inlet' || n.type === 'outlet') return { slug: 'interface', anchor: 'sub-patchers' };
    // one page, a section per node, headed by the node's title
    if (SPATIAL_TYPES.has(n.type)) return { slug: 'spatial', anchor: SPATIAL_TITLES[n.type].toLowerCase().replace(/\s+/g, '-') };
    return null;
  }

  // Right-click menu for a node's title bar. Selects the node first (unless it's
  // already part of a multi-selection), so commands act on the expected target —
  // mirroring the drag/click selection rules. Single-node-only items (Rename,
  // Roll up, CDP help, Manual…) are hidden when several windows are selected.
  function openNodeMenu(n, x, y) {
    if (!selection.has(n.id)) { setSelection([n.id]); setFocus(n.id); }
    const many = selection.size > 1 && selection.has(n.id);
    const count = selection.size;
    const win = n.el;
    const shade = win.querySelector('.gwin-shade');
    openMenuAt(x, y, () => {
      const items = [];
      if (!many && n.type === 'subpatch') items.push({ label: 'Open', action: () => showScope(n.id) }, { sep: true });
      if (!many) items.push({ label: 'Rename…', action: () => renameNode(n) });
      items.push({ label: many ? `Duplicate ${count} windows` : 'Duplicate', action: () => duplicateSelection() });
      items.push({ label: `Copy${many ? ` ${count} windows` : ''}  (${modKey}C)`, action: () => copySelection() });
      items.push({ sep: true });
      items.push({ label: `Encapsulate  (${modKey}G)`, action: () => encapsulateSelection() });
      if ([...selection].some((id) => node(id)?.type === 'subpatch')) items.push({ label: `De-encapsulate  (${modKey}⇧G)`, action: () => deencapsulateSelection() });
      items.push({ sep: true });
      if (!many && shade) items.push({ label: win.classList.contains('shaded') ? 'Roll down' : 'Roll up', action: () => shade.click() });
      items.push({ label: 'Bring to front', action: () => { win.style.zIndex = ++zTop; } });
      if (!many && n.toggleHelpPanel) items.push({ label: 'CDP help', checked: win.classList.contains('help-open'), action: () => n.toggleHelpPanel() });
      const doc = many ? null : manualTarget(n);
      if (doc) items.push({ label: 'Manual…', action: () => openManual(doc.slug, doc.anchor, doc.mode) });
      // Only on nodes with curated parameter ranges to leave behind.
      if (!many && n.setUnlocked) {
        items.push({ sep: true });
        items.push({ label: 'Unlock ranges', checked: !!n.state.unlocked, action: () => n.setUnlocked(!n.state.unlocked) });
      }
      items.push({ sep: true });
      items.push(many
        ? { label: `Delete ${count} windows  (⌫)`, action: () => deleteSelection() }
        : { label: 'Delete  (⌫)', action: () => requestRemove(n) });
      return items;
    });
  }

  // Mark one window as focused (the Delete-key target) and ring it.
  function setFocus(id) {
    if (focusedId === id) return;
    focusedId = id;
    for (const m of patch.nodes.values()) m.el?.classList.toggle('focused', m.id === id);
  }
  // ---- multi-selection (move / copy / delete target) ------------------------
  const syncSelectionClass = () => { for (const m of patch.nodes.values()) m.el?.classList.toggle('selected', selection.has(m.id)); };
  function setSelection(ids) {
    selection.clear();
    for (const id of ids) if (node(id)) selection.add(id);
    syncSelectionClass();
    const last = [...selection].pop();
    if (last) setFocus(last);
  }
  const toggleSelection = (id) => { if (!node(id)) return; selection.has(id) ? selection.delete(id) : selection.add(id); syncSelectionClass(); };
  const clearSelection = () => { if (selection.size) { selection.clear(); syncSelectionClass(); } };
  // The working set for a command: the multi-selection, else the single focused node.
  const effectiveSelection = () => (selection.size ? [...selection] : (focusedId ? [focusedId] : []));

  // Pan (and, where needed, zoom) so a window sits centred in the viewport.
  // Keeps the current zoom when the window already reads well at it: zooms in
  // only as far as natural size when the view is zoomed far out, and out just
  // enough to fit when the window overflows the viewport.
  function centerOnNode(n) {
    if (!n.el) return;
    const pad = 40;   // canvas-unit breathing room, matching zoomToFit
    const w = n.el.offsetWidth, h = n.el.offsetHeight;
    const fit = Math.min(desktop.clientWidth / (w + pad * 2), desktop.clientHeight / (h + pad * 2));
    const z = clamp(clamp(zoom, Math.min(1, fit), fit), ZMIN, ZMAX);
    if (z !== zoom) setZoom(z);
    desktop.scrollTo({
      left: (n.x + w / 2) * zoom - desktop.clientWidth / 2,
      top: (n.y + h / 2) * zoom - desktop.clientHeight / 2,
      behavior: 'smooth',
    });
  }

  // Bring a window to the front, un-shade (maximise) it, focus it, and pan the
  // viewport so it's centred — used by the View menu to surface a window that
  // may be buried, rolled up, or off-screen.
  function revealNode(n) {
    if (!inScope(n)) showScope(parentOf(n));   // hop to the level it lives on
    n.el.style.zIndex = ++zTop;
    if (n.el.classList.contains('shaded')) {
      n.el.classList.remove('shaded');
      const sh = n.el.querySelector('.gwin-shade');
      if (sh) sh.textContent = '▾';
      updateCablesFor(n.id);
      persist();
    }
    setFocus(n.id);
    centerOnNode(n);
  }

  // Delete a window — but always confirm first (it drops the window's cables too),
  // and never remove the last Output, since that's the only place to Run/save.
  let confirmingDelete = false;
  async function requestRemove(n) {
    if (confirmingDelete || !patch.nodes.has(n.id)) return;
    confirmingDelete = true;
    try {
      const outputs = [...patch.nodes.values()].filter((x) => x.type === 'output').length;
      if (n.type === 'output' && outputs <= 1) {
        await gemAlert(
          'The <b>Output</b> window can’t be deleted — it’s the only one, and it’s where you Run and save a result.<br><br>Add another with <b>File ▸ Add audio file output</b> first if you want to remove this one.',
          [{ label: 'OK', value: 'ok', primary: true }],
        );
        return;
      }
      const inside = descendantCount(n.id);
      const choice = await gemAlert(
        `Delete the <b>${titleOf(n)}</b> window${inside ? ` and the ${inside} window${inside === 1 ? '' : 's'} inside it` : ''}? Its cables go too.<br>You can bring it back with <b>Edit ▸ Undo</b>.`,
        [{ label: 'Cancel', value: 'cancel' }, { label: 'Delete', value: 'delete', primary: true }],
      );
      if (choice === 'delete') removeNode(n);
    } finally {
      confirmingDelete = false;
    }
  }

  // Delete every selected node in one undoable step, with a single confirm. The
  // last Output is protected (skipped); a single-node selection reuses requestRemove.
  async function deleteSelection() {
    if (confirmingDelete) return;
    let targets = effectiveSelection().map(node).filter((n) => n && n.type !== 'log' && patch.nodes.has(n.id));
    if (!targets.length) return;
    if (targets.length === 1) return requestRemove(targets[0]);
    confirmingDelete = true;
    try {
      const totalOutputs = [...patch.nodes.values()].filter((x) => x.type === 'output').length;
      const selOutputs = targets.filter((x) => x.type === 'output').length;
      if (selOutputs >= totalOutputs && totalOutputs > 0) {
        targets = targets.filter((x) => x.type !== 'output');   // never remove the last Output
        if (!targets.length) {
          await gemAlert('The <b>Output</b> window can’t be deleted — it’s where you Run and save a result.<br><br>Add another with <b>File ▸ Add audio file output</b> first.', [{ label: 'OK', value: 'ok', primary: true }]);
          return;
        }
      }
      const inside = targets.reduce((k, t) => k + descendantCount(t.id), 0);
      const choice = await gemAlert(
        `Delete <b>${targets.length}</b> windows${inside ? ` (and the ${inside} inside sub-patchers)` : ''}? Their cables go too.<br>You can bring them back with <b>Edit ▸ Undo</b>.`,
        [{ label: 'Cancel', value: 'cancel' }, { label: 'Delete', value: 'delete', primary: true }],
      );
      if (choice !== 'delete') return;
      for (const n of targets) removeNode(n);
      clearSelection();
      recordHistory();   // one deterministic undo entry for the whole multi-delete
    } finally {
      confirmingDelete = false;
    }
  }

  // ---- node factories -------------------------------------------------------
  // A Source is now purely an audio-file loader; synthesis lives in Generator
  // nodes (see spawnGenerator / the Generate menu).
  function spawnSource(init = null) {
    const pos = cascadePos();
    const n = { id: patch.nodes.size ? patch.nextId() : 'src', type: 'source', ...pos,
      source: { kind: 'file', wav: null, name: null }, waveCache: init?.wave || null,
      inPorts: [], outPort: { name: 'out', kind: 'audio' } };
    const wave = el('canvas', { style: 'height:70px' });
    // Only Sources get Crop — it replaces this node's own audio with the region.
    // Cropping detaches a url source: the region no longer matches the remote file.
    attachWaveZoom(wave, () => n.source.wav, () => n.source.name || 'Source',
      (cropped, label) => { n.source.kind = 'file'; n.source.url = null; setWav(cropped, label); },
      () => n.waveCache);
    const status = el('div', { class: 'muted src-name', style: 'font-size:14px;margin:4px 0', textContent: 'empty' });
    // The status line shows the file name, which can be far longer than the
    // window is wide (and unbreakable — underscores, no spaces). CSS keeps it
    // inside the window on at most two lines; anything long enough to be cut
    // gets the full text as a tooltip.
    // Title the window after its file (see applyTitle). Not n.name: that is the
    // user's own label, saved with the patch and offered back in Rename.
    const setFileTitle = (name) => { n.fileTitle = name && name !== 'Source' ? name : null; applyTitle(n); };
    const setStatus = (text) => {
      status.textContent = text;
      if (text.length > 28) status.setAttribute('data-tip', text); else status.removeAttribute('data-tip');
    };
    const transport = makeTransport(() => n.source.wav);
    n.transportDispose = transport.dispose;

    // ⓘ readout: decode the loaded file's header and report its native format.
    // CDP effects inherit the input rate, so a file whose rate differs from the
    // session rate keeps its own rate through the chain — we flag that mismatch.
    const info = el('div', { class: 'muted sr-info', style: 'font-size:13px;margin:2px 0;display:none;white-space:pre-line' });
    // Offered only on a rate mismatch: resample this file to the session rate via
    // CDP's housekeep respec (cubic-spline SRC), so the whole chain runs at it.
    const resampleBtn = el('button', { type: 'button', class: 'secondary', style: 'display:none;margin:2px 0;font-size:13px', textContent: 'Resample' });
    let infoOpen = false;
    const chanName = (c) => (c === 1 ? 'mono' : c === 2 ? 'stereo' : `${c}ch`);
    const fmtDur = (s) => (s >= 1 ? `${s.toFixed(2)}s` : `${Math.round(s * 1000)}ms`);
    const renderInfo = () => {
      const wav = n.source.wav;
      if (!wav) { info.textContent = ''; info.classList.remove('sr-warn'); status.classList.remove('sr-warn'); info.style.display = infoOpen ? '' : 'none'; resampleBtn.style.display = 'none'; return; }
      let d; try { d = decodeAudio(wav); } catch { info.textContent = 'unrecognised audio format'; info.classList.remove('sr-warn'); status.classList.remove('sr-warn'); info.style.display = infoOpen ? '' : 'none'; resampleBtn.style.display = 'none'; return; }
      const mismatch = d.sampleRate !== sessionRate;
      const tag = n.source.resampledFrom ? `  ·  ↻ resampled from ${(n.source.resampledFrom / 1000).toFixed(1)} kHz` : '';
      info.textContent = `${d.sampleRate} Hz · ${d.bitDepth || '?'}-bit · ${chanName(d.numChannels)} · ${fmtDur(d.length / d.sampleRate)}${tag}`
        + (mismatch ? `\n⚠ differs from session rate (${(sessionRate / 1000).toFixed(1)} kHz)` : '');
      info.classList.toggle('sr-warn', mismatch);
      status.classList.toggle('sr-warn', mismatch);
      if (mismatch) infoOpen = true;   // never hide an active warning
      info.style.display = infoOpen ? '' : 'none';
      resampleBtn.textContent = `Resample ${(d.sampleRate / 1000).toFixed(1)} → ${(sessionRate / 1000).toFixed(1)} kHz`;
      resampleBtn.style.display = mismatch ? '' : 'none';
    };
    sourceInfoHooks.add(renderInfo);   // live-refresh when the session rate changes
    n.infoDispose = () => sourceInfoHooks.delete(renderInfo);

    // `store: false` is for audio that came *out* of the store — re-putting it
    // would hash and write the same bytes again for nothing.
    const setWav = (wav, label, { store = true } = {}) => { n.source.wav = wav; n.waveCache = null; n.source.name = label; n.source.resampledFrom = null; drawWave(wave, wav); setStatus(label); setFileTitle(label); transport.setEnabled(true); n.setDraggable(true); renderInfo(); if (store) rememberSourceAudio(n, wav); markDirty(); };
    n.setWav = setWav;   // lets the waveform editor promote a region into this Source

    // Any async fill (store restore, URL fetch, file decode, legacy regen) parks
    // its promise on n.loading while in flight. The graph runner awaits it before
    // reading the Source, so a play pressed right after a reload — before a large
    // file is back from the store — waits for the audio instead of failing with
    // "Source is empty". Errors are already reported by each fill; here they just
    // resolve the wait (the run then gives the accurate empty-Source message).
    const trackLoad = (p) => {
      const q = p.catch(() => {}).finally(() => { if (n.loading === q) n.loading = null; });
      n.loading = q;
      return p;
    };

    const fileInput = el('input', { type: 'file', accept: 'audio/*,.wav', style: 'display:none' });
    // Picking a file demotes a url source back to kind:'file' — otherwise the
    // saved patch would still carry the url and reload the wrong audio.
    fileInput.onchange = (e) => { const f = e.target.files[0]; if (!f) return; trackLoad((async () => { try { const wav = await fileToWav(f); n.source.kind = 'file'; n.source.url = null; setWav(wav, f.name); } catch (err) { logError(err.message); } })()); };
    const choose = el('button', { type: 'button', textContent: 'Choose file…' });
    choose.onclick = () => fileInput.click();
    // Fetch audio from a web address into this Source. URL sources are the one
    // kind that round-trips through save/load and share links: only the address
    // is stored and the audio is re-fetched. Used by recipes (bundled audio/),
    // shared patches, and the URL… button.
    const loadFromUrl = async (url, name) => {
      n.source.kind = 'url'; n.source.url = url; n.source.name = name || url;
      setStatus('loading…');
      try {
        const resp = await fetch(new URL(url, location.href));
        if (!resp.ok) throw new Error(`fetch ${url}: ${resp.status}`);
        setWav(await fileToWav(await resp.blob()), name || url.split('/').pop());
      } catch (e) {
        setStatus('load failed');
        logError(`audio URL failed: ${e.message} — the file's server must allow cross-origin (CORS) fetches`);
      }
    };
    const urlBtn = el('button', { type: 'button', class: 'secondary', textContent: 'URL…', title: 'Load audio from a web address — URL sources travel with saved patches and share links' });
    urlBtn.onclick = async () => {
      const u = await gemPrompt('Audio file URL<br><span class="muted">WAV/AIFF load directly; other formats decode via the browser.<br>The file’s server must allow cross-origin (CORS) fetches.</span>',
        n.source.url || '', { ok: 'Load', placeholder: 'https://example.com/sound.wav', examples: DEMO_SOUNDS });
      if (u) trackLoad(loadFromUrl(u));
    };
    const infoBtn = el('button', { type: 'button', class: 'secondary', textContent: 'ⓘ', title: 'Show audio file format (sample rate, bit depth, channels, duration)' });
    infoBtn.onclick = () => { infoOpen = !infoOpen; renderInfo(); };
    resampleBtn.onclick = async () => {
      const wav = n.source.wav; if (!wav) return;
      let origRate = null; try { origRate = decodeAudio(wav).sampleRate; } catch { /* leave null */ }
      resampleBtn.disabled = true;
      const prev = resampleBtn.textContent; resampleBtn.textContent = 'resampling…';
      try {
        // housekeep respec mode 1 = RESAMPLE to one of CDP's supported rates
        // (our session rates 44100/48000/96000 all qualify); preserves channels.
        const { bytes } = await cdp.process('housekeep', ['respec', '1', '$IN', '$OUT', String(sessionRate)], wav);
        setWav(bytes, n.source.name);          // re-decodes → warning + this button clear
        n.source.resampledFrom = origRate;     // …then mark the audio as converted (ⓘ note persists)
        renderInfo();
        log(`resampled "${n.source.name}" ${origRate ?? '?'} → ${sessionRate} Hz`);
      } catch (err) { logError('resample failed: ' + err.message); resampleBtn.textContent = prev; }
      finally { resampleBtn.disabled = false; }
    };

    const body = el('div', {}, el('div', { style: 'display:flex;gap:6px;align-items:center' }, choose, urlBtn, infoBtn), fileInput, status, info, resampleBtn, wave, transport.wrap);
    makeWindow(n, 'Source', body, { dragOut: { getWav: () => n.source.wav, getName: () => n.name || n.source.name || 'source' } });
    // A url source fetches and decodes itself on load, so a recipe or shared
    // patch renders without a manual file pick.
    if (init && init.kind === 'url' && init.url) trackLoad(loadFromUrl(init.url, init.name));
    // Restoring a saved patch: legacy tone/pulse sources from older patches
    // regenerate their audio once.
    if (init && (init.kind === 'tone' || init.kind === 'pulses')) {
      n.source.kind = init.kind;
      trackLoad((async () => {
        try {
          const wav = init.kind === 'pulses' ? genPulses(init.freq, init.dur) : await genTone(init.freq, init.dur);
          setWav(wav, `${init.kind} ${init.freq}Hz ${init.dur}s`);
        } catch (e) { logError(e.message); }
      })());
    }
    // Plugin host state can carry the source's WAV bytes inline (small samples only),
    // so a reloaded file source restores its audio + waveform instead of reopening
    // empty. Takes precedence over any url/tone regeneration above.
    if (init && init.wavB64) {
      try { setWav(b64ToBytes(init.wavB64), init.name || 'Source'); }
      catch (e) { logError('source restore failed: ' + e.message); }
    } else if (init?.kind === 'file' && init.name) {
      // A file Source whose audio didn't come back with it. Name it anyway — the
      // patch always carries that — so it's clear *which* file to reopen rather
      // than leaving a blank window. Filled in below if the store has the sound.
      setStatus(init.name + ' · not stored here');
      setFileTitle(init.name);
      // The document keeps naming the file (and its stored audio) while that
      // audio is still on its way back from the store — otherwise a snapshot
      // taken meanwhile (undo / redo's history entry) differs from the one it
      // was loaded from, and undo would cut off the redo branch.
      n.source.name = init.name;
      if (init.audioKey) n.source.wavKey = init.audioKey;
      const showCached = (w) => { n.waveCache = w; drawWaveCache(wave, w); setStatus(init.name + ' · waveform cached'); };
      // `wave` in a saved patch predates the local audio store (and still comes
      // from a native host), so keep honouring it.
      if (n.waveCache) showCached(n.waveCache);
      // Browser: audio and waveform both come from the local store, keyed by content.
      if (init.audioKey) {
        trackLoad(restoreSourceAudio(n, init.audioKey, init.name, {
          showWave: showCached,
          apply: (bytes, name) => setWav(bytes, name, { store: false }),
        }));
      }
    } else if (n.waveCache) {
      drawWaveCache(wave, n.waveCache);
      setStatus((init?.name || 'Source') + ' · waveform cached');
      setFileTitle(init?.name);
    }
    return n;
  }

  // Audition helper for Generator nodes: run the synth program now (with the node's
  // inline envelopes + data) and return WAV. Cabled breakpoints only apply on a full
  // graph run; here we mirror the runner's inline-envelope/data staging.
  async function genAudio(spec, n) {
    const gdur = genDuration(spec, n.state?.values, n.data);
    const brk = {};
    for (const [name, e] of Object.entries(n.state?.envs || {})) {
      if (!e || !e.text || !e.text.trim()) continue;
      const pr = spec.params.find((q) => q.name === name && q.env);
      if (!pr) continue;
      brk[name] = envToBrk(parseBrk(e.text), pr, gdur, e);
    }
    return applyGenerator(cdp, spec, n.state?.values || {}, { brk, data: n.data });
  }

  // Generators whose freeform $DATA is a newsynth SPECTRUM ("time pno level …"):
  // these get the partials multislider instead of a plain textarea.
  const PARTIALS_GENS = new Set(['addsynth', 'addsynth_packets']);

  // Extract a newsynth SPECTRUM (timbre-frame list) from a PVOC .ana by running
  // get_partials at a fixed time interval (one frame every `intervalMs` ms),
  // relative to `fundamental`. get_partials normalises each window to its own
  // loudest partial (level only — no overall amplitude), so we scale each frame
  // by the SOURCE's RMS envelope at that time: the resynthesis then keeps the
  // sound's dynamics (e.g. a gong decaying) instead of a flat, level spectrum.
  // `audioBytes` is the source WAV (for the envelope); without it frames stay
  // window-normalised. Returns a "time pno level …" string (first frame at t=0).
  async function analyseSpectrum(anaBytes, dur, fundamental, intervalMs, audioBytes, maxFrames = 1000) {
    const maxPartial = 32, threshold = 0.02;
    const step = Math.max(0.01, (intervalMs || 500) / 1000);
    const times = [];
    for (let t = 0; t < dur - 1e-3 && times.length < maxFrames; t += step) times.push(+t.toFixed(3));
    if (!times.length) times.push(0);
    // Source amplitude envelope: RMS over a window (~the frame step) at each time.
    let sig = null, sr = 0;
    if (audioBytes) { try { const d = decodeAudio(audioBytes); sig = d.channelData[0]; sr = d.sampleRate; } catch { /* no envelope */ } }
    const rms = (t) => {
      if (!sig) return 1;
      const half = Math.max(1, Math.round(step * sr / 2)), c = Math.round(t * sr);
      let s = 0, k = 0;
      for (let i = Math.max(0, c - half); i < Math.min(sig.length, c + half); i++) { s += sig[i] * sig[i]; k++; }
      return k ? Math.sqrt(s / k) : 0;
    };
    const frames = [];
    for (const t of times) {
      const res = await cdp.run('get_partials',
        ['harmonic', '3', '/in.ana', '/out.txt', String(fundamental), String(threshold), String(t), '-v'],
        { inputs: { '/in.ana': anaBytes }, outputs: ['/out.txt'] });
      const out = res.outputs['/out.txt'] && new TextDecoder().decode(res.outputs['/out.txt']);
      if (!out) continue;                                    // silence / no harmonics here
      const line = out.split('#').pop().split('\n').map((l) => l.trim()).find(Boolean);  // drop pitch-BPF header
      if (!line) continue;
      const tok = line.split(/\s+/).map(Number).slice(1);    // drop the line's own time field
      const pairs = [];
      for (let i = 0; i + 1 < tok.length; i += 2) if (tok[i] >= 1 && tok[i] <= maxPartial) pairs.push([tok[i], tok[i + 1]]);
      if (pairs.length) frames.push({ t, pairs, amp: rms(t) });
      await new Promise((r) => setTimeout(r));   // yield so the per-frame Wasm instance can be GC'd
    }
    if (!frames.length) return null;
    const maxAmp = Math.max(...frames.map((f) => f.amp)) || 1;   // loudest frame → full level
    const t0 = frames[0].t;                                      // newsynth requires the first frame at t=0
    return frames.map((f) => {
      const g = sig ? f.amp / maxAmp : 1;                        // per-frame amplitude (decay/swell)
      const vals = f.pairs.flatMap(([p, l]) => [p, +Math.min(1, l * g).toFixed(3)]);
      return [+(f.t - t0).toFixed(3), ...vals].join(' ');
    }).join('\n');
  }

  // Inharmonic import (gongs, bells, marimbas): find the sound's fixed spectral
  // modes from its strongest window, then track each mode's amplitude over time.
  // newsynth accepts non-integer partial *ratios* (first must be 1), so the modes
  // become partial ratios relative to the lowest, with per-mode time-varying
  // levels — capturing inharmonicity AND each mode's own decay. Returns
  // { data, f0 } (f0 = fundamental Hz, for the device Frequency) or null.
  async function analyseInharmonic(anaBytes, dur, intervalMs, maxFrames = 1000) {
    const maxModes = 32, relThr = 0.02;
    const step = Math.max(0.01, (intervalMs || 500) / 1000);
    const times = [];
    for (let t = 0; t < dur - 1e-3 && times.length < maxFrames; t += step) times.push(+t.toFixed(3));
    if (!times.length) times.push(0);
    // One PVOC window → its analysis channels {frq, amp} (specinfo print as text).
    const windowChannels = async (t) => {
      const r = await cdp.run('specinfo', ['print', '/in.ana', '/w.txt', String(t), '-w1'],
        { inputs: { '/in.ana': anaBytes }, outputs: ['/w.txt'] });
      const txt = r.outputs['/w.txt'] ? new TextDecoder().decode(r.outputs['/w.txt']) : '';
      const ch = []; const re = /amp\[\d+\]\s*=\s*([-\d.]+)\s*frq\[\d+\]\s*=\s*([-\d.]+)/g; let m;
      while ((m = re.exec(txt))) ch.push({ amp: +m[1], frq: +m[2] });
      return ch;
    };
    const windows = [];
    // Yield between windows so each pass's Wasm instance can be GC'd before the next.
    for (const t of times) { windows.push({ t, ch: await windowChannels(t) }); await new Promise((r) => setTimeout(r)); }
    // Modes come from the highest-energy window (the attack), as thresholded peaks.
    const energy = (ch) => ch.reduce((s, c) => s + c.amp * c.amp, 0);
    const rep = windows.slice().sort((a, b) => energy(b.ch) - energy(a.ch))[0];
    if (!rep || !rep.ch.length) return null;
    let peaks = [];
    for (let i = 1; i < rep.ch.length - 1; i++) {
      const c = rep.ch[i];
      if (c.frq > 40 && c.amp > rep.ch[i - 1].amp && c.amp >= rep.ch[i + 1].amp) peaks.push(c);
    }
    const maxPk = Math.max(...peaks.map((p) => p.amp)) || 1;
    peaks = peaks.filter((p) => p.amp > relThr * maxPk).sort((a, b) => b.amp - a.amp).slice(0, maxModes);
    const modes = peaks.sort((a, b) => a.frq - b.frq).map((p) => p.frq);
    if (modes.length < 2) return null;
    const f0 = modes[0], ratios = modes.map((f) => f / f0), band = (f) => Math.max(15, f * 0.03);
    // Each mode's amplitude per window (max channel amp within a ±band of the mode).
    const frames = windows.map((w) => ({ t: w.t, amps: modes.map((f) => {
      let a = 0, b = band(f);
      for (const c of w.ch) if (Math.abs(c.frq - f) < b) a = Math.max(a, c.amp);
      return a;
    }) }));
    const gmax = Math.max(...frames.flatMap((f) => f.amps)) || 1;
    const t0 = frames[0].t;
    const data = frames.map((f) => {
      const vals = [];
      ratios.forEach((r, i) => {
        vals.push(Math.abs(r - 1) < 1e-6 ? '1' : +r.toFixed(4), +Math.min(1, f.amps[i] / gmax).toFixed(3));
      });
      return [+(f.t - t0).toFixed(3), ...vals].join(' ');
    }).join('\n');
    return { data, f0 };
  }

  // Detect a source's fundamental (Hz) from its PVOC .ana via repitch getpitch,
  // taking the median of the voiced pitch points. Null if no clear pitch.
  async function detectFundamental(anaBytes) {
    try {
      const r = await cdp.run('repitch', ['getpitch', '2', '/in.ana', '/out.ana', '/pitch.txt'],
        { inputs: { '/in.ana': anaBytes }, outputs: ['/pitch.txt'] });
      const txt = r.outputs['/pitch.txt'] && new TextDecoder().decode(r.outputs['/pitch.txt']);
      if (!txt) return null;
      const hz = txt.trim().split('\n').map((l) => +l.trim().split(/\s+/)[1]).filter((f) => f > 20 && f < 8000).sort((a, b) => a - b);
      return hz.length ? hz[Math.floor(hz.length / 2)] : null;
    } catch { return null; }
  }

  // A Generator node: parameter controls (with ∿ envelope automation + breakpoint
  // input ports) + an optional data box, driving a CDP synth program. Audio out only.
  function spawnGenerator(genId, init = null) {
    const spec = genById[genId];
    const pos = cascadePos();
    const state = { values: init ? { ...init.values } : {}, envs: init?.envs ? { ...init.envs } : {}, envsOff: { ...init?.envsOff }, unlocked: !!init?.unlocked };
    const n = { id: patch.nextId(), type: 'generator', genId, ...pos, state, wav: null, waveCache: init?.wave || null,
      data: init?.data ?? (spec.data ? spec.data.default : null),
      // Spectrum generators get a ◇ spectral input: cable a PVOC Analyse node in and
      // the ◇ Analyse button extracts its partials. Ignored by the runner (UI-time seed).
      inPorts: PARTIALS_GENS.has(genId) ? [{ name: 'analyse', kind: 'spectral', label: 'analyse (PVOC)' }] : [],
      outPort: { name: 'out', kind: 'audio' }, paramPorts: [] };
    const body = el('div', {});
    if (spec.blurb) body.appendChild(el('div', { class: 'muted', style: 'font-size:14px;margin-bottom:6px', textContent: spec.blurb }));
    const wave = el('canvas', { style: 'height:70px' });
    attachWaveZoom(wave, () => n.wav, () => spec.label || 'Generator', null, () => n.waveCache);
    const genBtn = el('button', { type: 'button', textContent: 'Generate' });
    let genPlaced = false;   // set when a sub-section places genBtn itself (partials gens share its row with Analyse)
    // Out-of-date indicator (like the Output node): once it has been generated,
    // any of this generator's own param/data/envelope edits shade the window and
    // flag the button until it's regenerated. `touch` also marks downstream stale.
    const markStale = () => { if ((!n.wav && !n.waveCache) || n.stale) return; n.stale = true; genBtn.textContent = '⟳ Generate'; n.el?.classList.add('stale'); wave.classList.add('stale'); };
    const clearStale = () => { n.stale = false; genBtn.textContent = 'Generate'; n.el?.classList.remove('stale'); wave.classList.remove('stale'); };
    // The envelope editors read the generator's length live (genDuration), so an
    // edit that changes it — Duration, or the last time in synfilt's data — must
    // redraw them: otherwise a seconds/beats axis keeps its old picture while
    // drags already map through the new span, and a point moves when touched.
    const envRefreshers = [];
    let lastDur = genDuration(spec, state.values, n.data);
    const touch = () => {
      markStale(); markDirty();
      const d = genDuration(spec, state.values, n.data);
      if (d !== lastDur) { lastDur = d; for (const r of envRefreshers) r(); }
    };
    const driven = {};
    const sockets = [];
    const refreshers = [];   // re-bound every row when the unlock flag flips
    const grid = paramGrid();
    if (spec.params.length) body.appendChild(grid);
    for (const p of spec.params) {
      if (state.values[p.name] == null) state.values[p.name] = p.default;
      if (p.choices) {
        // discrete parameter -> a GEM dropdown (its trigger spans the grid's
        // slider column through to the far edge)
        const sel = el('select', {});
        for (const [lbl, val] of p.choices) sel.appendChild(el('option', { value: val, textContent: lbl }));
        sel.value = String(state.values[p.name]);
        sel.onchange = () => { state.values[p.name] = sel.value; touch(); };
        grid.appendChild(el('div', { class: 'prow-head' },
          el('label', { class: 'prow-label', textContent: p.label }), sel));
        gemSelect(sel);
      } else {
        const canEnv = !!p.env;
        const { row, setDriven, refreshRange, refreshEnv } = paramRow(n.state, p, { canEnv, dur: () => genDuration(spec, state.values, n.data), onChange: touch, unlocked: () => !!n.state.unlocked, fullScreen: (name) => openEnvelopeEditor(envKey(n.id, name)) });
        registerEnv(n.id, p.name, refreshEnv);
        if (canEnv) envRefreshers.push(refreshEnv);
        if (refreshRange) refreshers.push(refreshRange);
        grid.appendChild(row);
        (n.paramInputs ??= {})[p.name] = row.querySelector('input[type=range]');   // so the analyser can set Frequency
        if (canEnv) {
          n.paramPorts.push({ name: 'param:' + p.name, kind: 'breakpoint', label: p.label });
          driven[p.name] = setDriven;
          sockets.push({ name: 'param:' + p.name, row });
        }
      }
    }
    if (spec.params.length) fitParamGrid(grid);
    // optional data box (e.g. chord notes, click times) — or, for spectrum
    // generators, the partials multislider editing the same $DATA string.
    if (spec.data) {
      if (PARTIALS_GENS.has(genId)) {
        // The bars manage the "first partial must be 1" rule themselves, so drop
        // that note from the label shown in the UI.
        // No label: the format hint lives in the list-mode placeholder instead, to
        // save UI space (the bars are self-explanatory).
        const ped = makePartialsEditor({ get: () => n.data, set: (v) => { n.data = v; }, onChange: touch,
          dur: () => Number(n.state?.values?.dur) || 2,
          // Live preview: animate the bars/playhead while this node's own audio plays.
          playback: { progress: () => (player.isPlaying(n.wav) ? player.progress() : null), subscribe: (fn) => player.on(fn) } });
        body.appendChild(ped.el);
        n.pedDispose = ped.dispose;
        // ◇ Analyse: pull the PVOC source cabled to the spectral input and extract
        // its partials as timbre frames. Harmonic mode reads levels at multiples of
        // the device Frequency; Inharmonic mode finds the sound's own spectral modes
        // (gongs/bells) and sets Frequency to the detected fundamental.
        const anaBtn = el('button', { type: 'button', class: 'secondary', textContent: '◇ Analyse', title: 'Extract partials from the PVOC source cabled to the ◇ input' });
        const modeSel = el('select', { title: 'Harmonic: partials at multiples of Frequency. Inharmonic: the sound’s own modes (gongs, bells).' });
        modeSel.appendChild(el('option', { value: 'harmonic', textContent: 'Harmonic' }));
        modeSel.appendChild(el('option', { value: 'inharmonic', textContent: 'Inharmonic' }));
        const intervalInput = el('input', { type: 'number', value: 500, min: 10, step: 10, style: 'width:4.5rem', title: 'Frame interval: one timbre frame is extracted every N ms of the source' });
        const pitchChk = el('input', { type: 'checkbox', checked: true });
        const pitchLbl = el('label', { style: 'display:inline-flex;align-items:center;gap:3px', title: 'Detect the source pitch and set Frequency so the resynthesis matches the original' },
          pitchChk, el('span', { class: 'muted', textContent: 'match pitch' }));
        // Restore saved analyse settings (mode / interval / match-pitch) from the
        // patch or recipe, and expose them for serialize() so they round-trip.
        const a0 = init?.analyse || {};
        if (a0.mode === 'inharmonic') modeSel.value = 'inharmonic';
        if (a0.intervalMs) intervalInput.value = a0.intervalMs;
        if (a0.matchPitch === false) pitchChk.checked = false;
        n.getAnalyse = () => ({ mode: modeSel.value, intervalMs: Math.max(10, Number(intervalInput.value) || 500), matchPitch: pitchChk.checked });
        // Update the Frequency slider (+ readout + state) to a detected pitch.
        const setFreq = (hz) => { const rng = n.paramInputs && n.paramInputs.frq; if (rng) { rng.value = hz; rng.dispatchEvent(new Event('input', { bubbles: true })); } else { n.state.values.frq = hz; } };
        anaBtn.onclick = async () => {
          const e = inEdge(patch, n.id, 'analyse');
          if (!e) { gemAlert('Cable a PVOC Analyse node into the ◇ input first.\nSource → PVOC Analyse (Process ▸ Spectral I/O) → ◇\nOr double-click the ◇ and one is made for you.'); return; }
          anaBtn.disabled = true; anaBtn.textContent = '◇ Analysing…';
          try {
            const up = await runner._resolve(patch, e.from.node, new Map(), e.from.port);
            if (!up || up.kind !== 'spectral') throw new Error('the ◇ input is not a spectral (PVOC) source');
            const intervalMs = Math.max(10, Number(intervalInput.value) || 500);
            // Frame count is derived from duration / interval. Each frame re-runs a
            // CDP program that stages the whole .ana into a fresh WebAssembly
            // instance, so many frames over a long (big-.ana) source exhaust the
            // tab's ~2-4 GB Wasm address space. Cap total work (frames × .ana bytes)
            // to a memory budget — big sources therefore allow fewer frames.
            const dur = up.dur || 2, WARN_AT = 100;
            const anaBytes = up.bytes.length;
            const MEM_BUDGET = 1024 * 1024 * 1024;   // ~1 GB of (frames × .ana) work
            const memCap = Math.max(4, Math.floor(MEM_BUDGET / Math.max(1, anaBytes)));
            const wantFrames = Math.max(1, Math.floor((dur - 1e-3) / Math.max(0.01, intervalMs / 1000)) + 1);
            const cap = Math.min(wantFrames, memCap);
            if (cap < wantFrames) {
              const proceed = await gemAlert(
                `This source is large (${dur.toFixed(0)} s, ${(anaBytes / 1048576).toFixed(0)} MB analysis). Analysing all ${wantFrames} frames would run out of WebAssembly memory, so it’ll be limited to <b>${cap}</b> frames.<br>For finer detail, analyse a shorter source (or a section of it).`,
                [{ label: 'Cancel', value: false }, { label: 'Analyse', value: true, primary: true }]);
              if (!proceed) return;
            } else if (cap > WARN_AT) {
              const proceed = await gemAlert(
                `This will extract <b>${cap}</b> timbre frames — one analysis pass per frame, so it may take a while.<br>Increase the interval for fewer frames.`,
                [{ label: 'Cancel', value: false }, { label: 'Continue', value: true, primary: true }]);
              if (!proceed) return;
            }
            if (modeSel.value === 'inharmonic') {
              const res = await analyseInharmonic(up.bytes, dur, intervalMs, cap);
              if (!res) throw new Error('no clear spectral modes found in the source');
              n.data = res.data; ped.reload();
              const hz = Math.round(res.f0);
              if (pitchChk.checked) setFreq(hz);   // play at the detected fundamental (lowest mode)
              touch();
              log(`analysed ${res.data.split('\n').length} frame(s), inharmonic — fundamental ${hz} Hz, ${intervalMs} ms/frame`);
            } else {
              // Harmonic: optionally detect the source pitch first so the extracted
              // harmonics align and playback matches the original pitch.
              let freq = Number(n.state.values.frq) || 220;
              if (pitchChk.checked) { const f0 = await detectFundamental(up.bytes); if (f0) { freq = Math.round(f0); setFreq(freq); } }
              // Pull the source audio (PVOC Analyse node's input) for the RMS
              // envelope, so the import keeps the sound's dynamics (a decay).
              let audioBytes = null;
              const ai = inEdge(patch, e.from.node, 'in');
              if (ai) { try { const a = await runner._resolve(patch, ai.from.node, new Map(), ai.from.port); if (a && a.kind === 'audio') audioBytes = a.bytes; } catch { /* envelope optional */ } }
              const data = await analyseSpectrum(up.bytes, dur, freq, intervalMs, audioBytes, cap);
              if (!data) throw new Error(`no significant partials found at ${freq} Hz — try matching Frequency to the source pitch`);
              n.data = data; ped.reload(); touch();
              log(`analysed ${data.split('\n').length} timbre frame(s) — ${intervalMs} ms/frame at ${freq} Hz`);
            }
          } catch (err) { logError('Analyse: ' + err.message); }
          finally { anaBtn.disabled = false; anaBtn.textContent = '◇ Analyse'; }
        };
        // Read top-to-bottom as set-up → analyse → generate: the analysis settings
        // first, then the ◇ Analyse action, then Generate (appended below).
        body.appendChild(el('div', { style: 'display:flex;align-items:center;gap:6px;margin-top:6px;flex-wrap:wrap' },
          modeSel, intervalInput, el('span', { class: 'muted', textContent: 'ms / frame' }), pitchLbl));
        // Analyse + Generate share a row (and genBtn is claimed here, so the
        // generic append below skips it for partials generators).
        body.appendChild(el('div', { style: 'display:flex;gap:6px;margin-top:4px' }, anaBtn, genBtn));
        genPlaced = true;
        gemSelect(modeSel);
      } else {
        const ta = el('textarea', { class: 'node-data', rows: 3, spellcheck: false, placeholder: spec.data.placeholder || '', style: 'width:100%;margin-top:4px' });
        ta.value = n.data || '';
        ta.oninput = () => { n.data = ta.value; touch(); };
        const dataEdit = textEditButton({
          title: `${spec.label} — ${spec.data.label}`,
          get: () => ta.value,
          apply: (text) => { ta.value = text; n.data = text; touch(); },
        });
        body.append(el('div', { style: 'display:flex;align-items:center;gap:6px;margin-top:6px' },
          el('div', { class: 'muted', style: 'font-size:13px;flex:1', textContent: spec.data.label }), dataEdit), ta);
      }
    }
    n.setParamDriven = (portName, on) => driven[portName.slice('param:'.length)]?.(on);
    const transport = makeTransport(() => n.wav);
    n.transportDispose = transport.dispose;
    const generate = async () => {
      try {
        n.wav = await genAudio(spec, n); n.waveCache = null; drawWave(wave, n.wav); transport.setEnabled(true);
        markDirty();    // downstream (the Output) is now out of date…
        clearStale();   // …but this generator is freshly current
      } catch (e) { logError(e.message); }
    };
    genBtn.onclick = generate;
    // Called by the runner during a Run with this generator's freshly computed
    // audio, so its preview/play come alive without a manual Generate. No
    // markDirty(): this audio reflects the current params, it isn't a fresh edit.
    n.setPreviewWav = (wav) => { if (!wav) return; n.wav = wav; n.waveCache = null; drawWave(wave, wav); transport.setEnabled(true); n.setDraggable(true); clearStale(); };
    body.append(...(genPlaced ? [] : [el('div', { style: 'margin-top:6px' }, genBtn)]), wave, transport.wrap);
    // Changing a range can move a value, which invalidates the rendered audio.
    if (refreshers.length) n.setUnlocked = makeUnlocker(n, () => { for (const fn of refreshers) if (fn()) markStale(); });
    makeWindow(n, spec.label, body, { help: () => describeGenerator(spec), dragOut: { getWav: () => n.wav, getName: () => n.name || spec.label } });
    if (n.state.unlocked) n.el.classList.add('unlocked');   // restored from a saved patch
    // inline breakpoint sockets: a visible ○ at the start of each automatable row.
    for (const s of sockets) {
      const g = makePort(n, { name: s.name, kind: 'breakpoint', label: s.name.slice(6) }, 'in');
      g.classList.add('rowport');
      s.row.querySelector('.prow-label').prepend(g);   // the label cell anchors it
    }
    if (init?.wavB64) {
      try { n.setPreviewWav(b64ToBytes(init.wavB64)); }
      catch (e) { logError('generator preview restore failed: ' + e.message); }
    } else if (n.waveCache) {
      drawWaveCache(wave, n.waveCache);
    }
    if (init?.stale) markStale();
    if (!init) generate();   // fresh node: synthesize once so it isn't empty
    return n;
  }

  // Build the modulation map for a code (Faust/Csound) generator's own inline
  // envelopes (cabled breakpoints are resolved by the runner at Run time).
  // Mirrors genAudio.
  function genCodeAudio(n) {
    const gdur = Number(n.state?.values?.dur) || 3;
    const mod = {};
    for (const [name, e] of Object.entries(n.state?.envs || {})) {
      if (!e || !e.text || !e.text.trim()) continue;
      const p = (n.params || []).find((q) => q.name === name && q.env);
      mod[name] = envToPoints(parseBrk(e.text), p, gdur, e);
    }
    return CODE_LANGS[n.type].render({ code: n.code, values: n.state?.values || {}, mod, dur: gdur, sampleRate: sessionRate });
  }

  const FAUST_HELP = [
    'FAUST DEVICE',
    '',
    'Write Faust DSP, press Compile, and it runs in the offline graph.',
    'Pick a preset to seed the editor, then edit freely. The code is',
    'saved with the patch.',
    '',
    'I/O is whatever the compiled DSP declares — the node rebuilds to match:',
    '  • 0 audio inputs  → a generator (renders Duration seconds)',
    '  • 1+ audio inputs → an effect (processes the input)',
    'Cables carry multichannel WAVs; a mono (1-in/1-out) effect on a',
    'stereo file processes each channel independently.',
    '',
    'Every UI control (hslider / nentry / button…) becomes an automatable',
    'parameter with a breakpoint input ○, exactly like the CDP nodes.',
    '',
    'A control held at 1 fires once per render (each render is a fresh DSP),',
    'so hslider("gate",1,0,1,1) with en.adsr(…, sustain=0, …) gives a',
    'one-shot decay — no envelope needed.',
  ].join('\n');

  const CSOUND_HELP = [
    'CSOUND DEVICE',
    '',
    'Write a Csound .csd (or a bare orchestra), press Compile, and it',
    'renders in the offline graph. Pick a preset to seed the editor,',
    'then edit freely. The code is saved with the patch.',
    '',
    'Score and orchestra are yours: write i-statements, or let an',
    'instrument compose with loops, schedule/schedulek and random — the',
    'whole gesture is rendered to a file.',
    '',
    'I/O follows the code — the node rebuilds to match:',
    '  • no audio input read → a generator (renders Duration seconds)',
    '  • in / ins / inch …   → an effect (processes the input cable)',
    '  • "in2.wav", "in3.wav" → extra input cables, read by name with',
    '    diskin2 / soundin (aIn[] diskin2 "in2.wav" takes any width)',
    'nchnls sets the output channels; a mono effect (nchnls = nchnls_i',
    '= 1) on a stereo file processes each channel independently.',
    '',
    'Parameters: every input control channel declared with chn_k',
    '  chn_k "cutoff", 1, 2, 1200, 40, 18000   ; Cutoff (Hz)',
    '        name   in  lin default min  max     label',
    'becomes an automatable parameter with a breakpoint input ○. Read',
    'it with  kcut chnget "cutoff"  — envelopes update it every k-cycle.',
    'A  ; @group Name  line starts a collapsible section of parameters.',
    '',
    '$DUR is the render length (s), in the orchestra and the score.',
    'The session rate replaces sr; I/O flags in <CsOptions> are ignored.',
  ].join('\n');

  // The scripted-DSP languages a code device can host. Each node's type names
  // its language; the device UI, editor, presets and runner are shared.
  const CODE_LANGS = {
    faust: { name: 'Faust', presets: FAUST_PRESETS, defaults: DEFAULT_CODE, compile: compileFaust, render: renderFaust, help: FAUST_HELP, maxDur: 30 },
    csound: { name: 'Csound', presets: CSOUND_PRESETS, defaults: DEFAULT_CSOUND_CODE, compile: compileCsound, render: renderCsound, help: CSOUND_HELP, maxDur: 120, library: loadCsoundLibraries },
  };
  function isCodeNode(n) { return n?.type === 'faust' || n?.type === 'csound'; }

  // A code device: write Faust or Csound, Compile, and run it in the offline
  // graph. The node's I/O is DYNAMIC — it rebuilds to match whatever the compiled
  // code declares (0 inputs ⇒ a generator with a Generate button; ≥1 input ⇒ an
  // effect). Every control becomes an automatable parameter with a breakpoint
  // input, like the CDP nodes. `kind` ('generator'|'effect') only seeds the
  // preset list + code; `lang` ('faust'|'csound') is the node's type.
  function spawnFaust(kind, init = null) { return spawnCodeDevice('faust', kind, init); }
  function spawnCsound(kind, init = null) { return spawnCodeDevice('csound', kind, init); }
  function spawnCodeDevice(lang, kind, init = null) {
    const L = CODE_LANGS[lang];
    const presets = L.presets[kind] || [];
    const pos = cascadePos();
    const state = { values: init ? { ...init.values } : {}, envs: init?.envs ? { ...init.envs } : {}, envsOff: { ...init?.envsOff }, open: { ...init?.open } };
    if (state.values.dur == null) state.values.dur = 3;
    // One audio input port per declared source cable (in, in2, in3…); 0 for a generator.
    const audioInPorts = (count) => Array.from({ length: count }, (_, i) => ({ name: i ? 'in' + (i + 1) : 'in', kind: 'audio', label: i ? 'in ' + (i + 1) : 'in' }));
    const n = { id: patch.nextId(), type: lang, codeKind: kind, [lang + 'Kind']: kind,
      code: init?.code ?? (presets[0]?.code || L.defaults[kind]), ...pos, state, wav: null, waveCache: init?.wave || null,
      params: [], nIn: kind === 'effect' ? 1 : 0, nOut: 1, nSources: kind === 'effect' ? 1 : 0,
      inPorts: audioInPorts(kind === 'effect' ? 1 : 0),
      outPort: { name: 'out', kind: 'audio' }, paramPorts: [] };

    const durDur = () => Number(state.values.dur) || 3;
    const wave = el('canvas', { style: 'height:70px' });
    attachWaveZoom(wave, () => n.wav, () => L.name + ' ' + kind, null, () => n.waveCache);
    const genBtn = el('button', { type: 'button', textContent: 'Generate' });
    const transport = makeTransport(() => n.wav);
    // A second transport living in the code-editor modal's preview strip.
    const modalTransport = makeTransport(() => n.wav);
    n.transportDispose = () => { transport.dispose(); modalTransport.dispose(); closeCodeEditor(n.id); };
    const markStale = () => { if ((!n.wav && !n.waveCache) || n.stale) return; n.stale = true; genBtn.textContent = '⟳ Generate'; n.el?.classList.add('stale'); wave.classList.add('stale'); };
    const clearStale = () => { n.stale = false; genBtn.textContent = 'Generate'; n.el?.classList.remove('stale'); wave.classList.remove('stale'); };
    // Param tweaks while the code editor is up re-render the preview after a
    // short settle (sliders fire per pixel). Code edits do NOT come through
    // here — auto-rendering mid-typing would compile half-written DSP.
    let regenTimer = 0;
    const touch = () => {
      markStale(); markDirty();
      if (!isCodeEditorOpen(n.id)) return;
      clearTimeout(regenTimer);
      regenTimer = setTimeout(() => { if (isCodeEditorOpen(n.id)) { if (n.nIn === 0) generate(); else previewEffect(); } }, 400);
    };

    // Header: preset picker + Compile. The picker is a live menu — built when it
    // opens — so example libraries that load later (Csound) just appear in it.
    const presetBtn = el('button', { type: 'button', class: 'secondary', textContent: 'Presets ▾' });
    const compileBtn = el('button', { type: 'button', class: 'secondary', textContent: 'Compile' });
    const head = el('div', { style: 'display:flex;gap:.5rem;align-items:center;margin-bottom:6px' }, presetBtn, compileBtn);
    // Library presets of this device's kind, once loaded: [{ lib, presets }].
    let libraries = [];
    L.library?.().then((libs) => {
      libraries = libs.map((lib) => ({ lib, presets: lib.presets.filter((p) => p.kind === kind) })).filter((x) => x.presets.length);
      n.codePresets = allPresets().map(({ id, label }) => ({ id, label }));
    }).catch(() => {});
    const allPresets = () => [...presets, ...libraries.flatMap((x) => x.presets)];
    // Menu items: the built-ins, then one submenu per library, grouped by category.
    const presetMenu = () => {
      const items = presets.map((p) => ({ label: p.label, action: () => applyPreset(p) }));
      for (const { lib, presets: lp } of libraries) {
        const groups = new Map();
        for (const p of lp) { if (!groups.has(p.group)) groups.set(p.group, []); groups.get(p.group).push(p); }
        const sub = [{ group: lib.license }];
        for (const [g, list] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
          sub.push({ label: g, submenu: list.sort((a, b) => a.label.localeCompare(b.label)).map((p) => ({ label: p.label, action: () => applyPreset(p) })) });
        }
        items.push({ sep: true }, { label: lib.title, submenu: sub });
      }
      return items;
    };
    dropdown(presetBtn, presetMenu);

    const editBtn = el('button', { type: 'button', textContent: 'Edit code…', style: 'width:100%;margin:0 0 4px' });
    editBtn.onclick = async () => {
      editBtn.disabled = true; editBtn.textContent = 'Loading…';
      try {
        modalTransport.setEnabled(!!n.wav);
        // Adopt the node's live param rows (and, for generators, the Duration
        // row) into the modal's panel — same DOM, same state, so the sliders
        // show and set the values the render actually uses. Returned on close.
        const adopted = [paramsBox];   // Duration rides along inside it
        const homes = adopted.map((elm) => ({ elm, parent: elm.parentNode, next: elm.nextSibling }));
        await openCodeEditor({
          id: n.id,
          title: `${L.name} ${kind}`,
          language: lang,
          code: n.code,
          wav: n.wav,
          stale: !!n.stale,
          transportWrap: modalTransport.wrap,
          params: adopted,
          presets,
          presetMenu,
          onPreset: applyPreset,
          onChange: (code) => { n.code = code; markStale(); markDirty(); },
          onCompile: (opts) => recompile(opts),
          onClose: () => {
            for (const h of homes) h.parent.insertBefore(h.elm, h.next);
            requestAnimationFrame(() => updateCablesFor(n.id));
          },
        });
        if (kind === 'effect' && !n.wav) previewEffect();   // seed the strip with the processed input
      } catch (e) { logError(e.message); }
      finally { editBtn.disabled = false; editBtn.textContent = 'Edit code…'; }
    };
    const errorBox = el('pre', { hidden: true, style: 'color:#e66;white-space:pre-wrap;margin:.3rem 0;font-size:12px' });
    const paramsBox = paramGrid();
    const durRow = paramRow(n.state, { name: 'dur', label: 'Duration (s)', min: 0.1, max: L.maxDur, default: 3, step: 0.1 }, { canEnv: false, onChange: touch }).row;
    const genBox = el('div', {}, el('div', { style: 'margin-top:6px' }, genBtn), wave, transport.wrap);
    const body = el('div', {}, head, editBtn, errorBox, paramsBox, genBox);

    // Rebuild the parameter rows + breakpoint sockets and re-create the audio in/out
    // ports from the current compiled spec (n.params / n.inPorts). Run after compile.
    const rebuild = () => {
      // Row widgets with menus (the ♪ unit picker) keep their popover on
      // <body>; drop the old rows' ones or every recompile leaves them behind.
      // (Not the Duration row's: that row is reused, re-appended below.)
      for (const b of paramsBox.querySelectorAll('button')) if (!durRow.contains(b) && b.popoverTargetElement?.parentElement === document.body) b.popoverTargetElement.remove();
      paramsBox.innerHTML = '';
      paramsBox.className = 'prows';   // fitParamGrid's column-dropping is per build
      n.portsIn.innerHTML = ''; n.portsOut.innerHTML = '';
      for (const k of Object.keys(n.portEl)) delete n.portEl[k];
      for (const p of n.inPorts) n.portsIn.appendChild(makePort(n, p, 'in'));
      if (n.outPort) n.portsOut.appendChild(makePort(n, n.outPort, 'out'));
      const driven = {};
      // Sections: params that declare a group (Csound `; @group`, Faust
      // h/v/tgroup) are shown under collapsible headers; ungrouped ones come
      // first, headed "Main" when there are other sections. With a dozen
      // controls or fewer everything starts open; past that only the first
      // section does — the rest open on a click (remembered in state.open) or
      // by themselves when one of their params is cabled or has an envelope.
      const sections = new Map();
      for (const p of n.params) {
        const g = p.group || '';
        if (!sections.has(g)) sections.set(g, []);
        sections.get(g).push(p);
      }
      if (sections.has('') && sections.size > 1) { const main = sections.get(''); sections.delete(''); sections.set('', main); }
      const order = [...sections.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : 0));
      const headed = sections.size > 1 || (sections.size === 1 && !sections.has(''));
      state.open ||= {};
      const many = n.params.length > 12;
      const groupOf = {};
      const groupRows = new Map();
      const setOpen = (g, on, { save = true } = {}) => {
        const sec = groupRows.get(g); if (!sec) return;
        if (save) state.open[g] = on;
        sec.header.classList.toggle('open', on);
        sec.header.firstChild.textContent = on ? '▾ ' : '▸ ';
        for (const r of sec.rows) r.style.display = on ? '' : 'none';
      };
      const busy = (p) => !!inEdge(patch, n.id, 'param:' + p.name) || !!(state.envs[p.name]?.text?.trim());
      let shown = 0;
      order.forEach((g) => {
        const list = sections.get(g);
        let header = null;
        if (headed) {
          const name = g || 'Main';
          header = el('div', { class: 'pgroup', title: 'Show / hide this section' }, el('span', { textContent: '▸ ' }), el('span', { textContent: name }), el('span', { class: 'pgroup-n', textContent: ` (${list.length})` }));
          header.addEventListener('click', () => {
            setOpen(g, !header.classList.contains('open'));
            syncPortHeight(n); requestAnimationFrame(() => updateCablesFor(n.id));
          });
          paramsBox.appendChild(header);
        }
        const rows = [];
        for (const p of list) {
          if (state.values[p.name] == null) state.values[p.name] = p.default;
          const { row, setDriven, refreshEnv } = paramRow(n.state, p, { canEnv: true, dur: durDur(), onChange: touch, fullScreen: (name) => openEnvelopeEditor(envKey(n.id, name)) });
          registerEnv(n.id, p.name, refreshEnv);
          paramsBox.appendChild(row);
          rows.push(row);
          groupOf[p.name] = g;
          driven[p.name] = setDriven;
          const port = makePort(n, { name: 'param:' + p.name, kind: 'breakpoint', label: p.label }, 'in');
          port.classList.add('rowport'); row.querySelector('.prow-label').prepend(port);
        }
        if (header) {
          groupRows.set(g, { header, rows });
          // Default: open sections in order until about eight controls show.
          const open = state.open[g] ?? (!many || shown < 8);
          setOpen(g, open || list.some(busy), { save: false });
          if (open) shown += list.length;
        }
      });
      // A generator's Duration shares the DSP params' grid rather than sitting in
      // one of its own, so its slider is the same length as theirs. Re-appended
      // on every rebuild because the loop above clears the box.
      if (n.nIn === 0) paramsBox.appendChild(durRow);
      fitParamGrid(paramsBox);
      n.setParamDriven = (portName, on) => {
        const name = portName.slice('param:'.length);
        driven[name]?.(on);
        // A cable needs its socket on screen: open the section it lands in.
        if (on && groupRows.has(groupOf[name]) && !groupRows.get(groupOf[name]).header.classList.contains('open')) {
          setOpen(groupOf[name], true, { save: false });
          syncPortHeight(n); requestAnimationFrame(() => updateCablesFor(n.id));
        }
      };
      for (const pp of n.paramPorts) if (inEdge(patch, n.id, pp.name)) n.setParamDriven(pp.name, true);
      genBox.hidden = n.nIn !== 0;
      // Last, once the param rows and generator strip are back: growCanvas()
      // measures offsetHeight, and mid-rebuild the emptied body could shrink the
      // canvas out from under a bottommost node.
      syncPortHeight(n);
      requestAnimationFrame(() => updateCablesFor(n.id));
    };

    const generate = async () => {
      try { n.wav = await genCodeAudio(n); n.waveCache = null; drawWave(wave, n.wav); transport.setEnabled(true); modalTransport.setEnabled(true); n.setDraggable(true); setCodeEditorWav(n.id, n.wav); markDirty(); clearStale(); }
      catch (e) { logError(e.message); }
    };
    n.setPreviewWav = (wav) => { if (!wav) return; n.wav = wav; n.waveCache = null; drawWave(wave, wav); transport.setEnabled(true); modalTransport.setEnabled(true); n.setDraggable(true); setCodeEditorWav(n.id, wav); clearStale(); };
    genBtn.onclick = generate;

    // Effect preview while the code editor is up: run the upstream subgraph
    // through this effect (runner.run resolves any node, like the Pick node's
    // preview) — the runner's onNode callback lands the processed audio in
    // n.setPreviewWav, which fills the modal's preview strip.
    let previewing = false;
    const previewEffect = async (opts = {}) => {
      if (previewing || n.nIn === 0) return;
      if (!n.inPorts.some((p) => inEdges(patch, n.id, p.name).length)) return;   // nothing cabled in
      previewing = true;
      try {
        await runner.run(patch, n.id);
        if (opts.play && n.wav) modalTransport.play();
      } catch (e) {
        logError(L.name + ' preview: ' + e.message);
        setCodeEditorErrors(n.id, e.message);
      } finally { previewing = false; }
    };

    let compilePromise = null, compiledCode = null, compiledSpec = null;
    // opts.play: audition the freshly generated audio (code editor Cmd/Ctrl+Enter).
    const recompile = async (opts = {}) => {
      // A code node compiles once immediately after it is spawned. A
      // programmatic edit can arrive while that initial compile is still in
      // flight, so wait for it and then compile again only if the source has
      // changed. This also coalesces repeated clicks on Compile.
      if (compilePromise) {
        await compilePromise;
        if (compiledCode === n.code && compiledSpec) return { ok: true, spec: compiledSpec };
      }
      const source = n.code;
      compileBtn.textContent = 'Compiling…'; compileBtn.disabled = true; errorBox.hidden = true;
      compilePromise = (async () => { try {
        const spec = await L.compile(source);
        const names = new Set(spec.params.map((p) => p.name));
        // drop cables to ports the new DSP no longer has (audio inputs + params)
        const newIns = audioInPorts(spec.nSources);
        const keepIn = new Set(newIns.map((p) => p.name));
        for (const p of n.inPorts) if (!keepIn.has(p.name)) for (const e of inEdges(patch, n.id, p.name)) removeEdge(e);
        for (const pp of n.paramPorts) { const nm = pp.name.slice('param:'.length); if (!names.has(nm)) { const e = inEdge(patch, n.id, pp.name); if (e) removeEdge(e); } }
        n.params = spec.params; n.nIn = spec.nIn; n.nOut = spec.nOut; n.nSources = spec.nSources;
        n.inPorts = newIns;
        n.paramPorts = spec.params.map((p) => ({ name: 'param:' + p.name, kind: 'breakpoint', label: p.label }));
        for (const k of Object.keys(state.values)) if (k !== 'dur' && !names.has(k)) delete state.values[k];
        for (const k of Object.keys(state.envs)) if (!names.has(k)) delete state.envs[k];
        for (const k of Object.keys(state.envsOff || {})) if (!names.has(k)) delete state.envsOff[k];
        rebuild();
        if (!opts.restoring) markDirty();
        setCodeEditorErrors(n.id, null);
        if (n.nIn === 0) {
          const gen = opts.restoring && (n.wav || n.waveCache) ? Promise.resolve() : generate();
          // Play only after a successful render (a failed one leaves the node stale).
          if (opts.play) gen.then(() => { if (n.wav && !n.stale) modalTransport.play(); });
        } else {
          if (!(opts.restoring && (n.wav || n.waveCache))) {
            n.wav = null; n.waveCache = null; transport.setEnabled(false); modalTransport.setEnabled(false); setCodeEditorWav(n.id, null);
          }
          // With the editor up, re-render the input chain through the new DSP.
          if (isCodeEditorOpen(n.id)) previewEffect(opts);
        }
        compiledCode = source; compiledSpec = spec;
        return { ok: true, spec };
      } catch (e) {
        errorBox.textContent = e.message; errorBox.hidden = false; logError(L.name + ': ' + e.message);
        setCodeEditorErrors(n.id, e.message);
        return { ok: false, error: e };
      } finally { compileBtn.textContent = 'Compile'; compileBtn.disabled = false; }
      })();
      const current = compilePromise;
      try { return await current; }
      finally { if (compilePromise === current) compilePromise = null; }
    };
    compileBtn.onclick = () => recompile();
    const setCode = (code) => {
      if (typeof code !== 'string') throw new Error(L.name + ' source code must be a string');
      n.code = code; refreshCodeEditor(n.id, code); markStale(); markDirty();
      return code;
    };
    // Library presets fetch their source on first use.
    const presetCode = async (p) => p.code ?? await p.load();
    const applyPreset = async (p) => {
      try { setCode(await presetCode(p)); }
      catch (e) { logError(e.message); return { ok: false, error: e }; }
      return recompile();
    };

    // Programmatic code surface used by WebMCP. Keep these operations on the
    // live node so they share the editor, stale state, compile errors and
    // dynamic-port rebuild path with the visible controls.
    n.codePresets = presets.map(({ id, label }) => ({ id, label }));
    n.setCode = setCode;
    n.setPreset = async (id) => {
      if (L.library) await L.library().catch(() => {});   // library ids resolve once loaded
      const p = allPresets().find((x) => x.id === id);
      if (!p) throw new Error(`no ${kind} ${L.name} preset '${id}' — choose: ${allPresets().map((x) => x.id).join(', ')}`);
      setCode(await presetCode(p));
      return p;
    };
    n.compileCode = async () => {
      const result = await recompile();
      if (!result.ok) throw result.error;
      return result.spec;
    };

    makeWindow(n, `${L.name} ${kind}`, body,
      { help: () => Promise.resolve(L.help), dragOut: { getWav: () => n.wav, getName: () => n.name || lang } });
    rebuild();      // initial ports/params from the kind default (before compile)
    if (init?.wavB64) {
      try { n.setPreviewWav(b64ToBytes(init.wavB64)); }
      catch (e) { logError(L.name + ' preview restore failed: ' + e.message); }
    } else if (n.waveCache) {
      drawWaveCache(wave, n.waveCache);
    }
    if (init?.stale) markStale();
    n.codeReady = recompile({ restoring: !!init });    // compile loaded code for dynamic I/O; keep its cached audio
    return n;
  }

  // ---- CDP help text --------------------------------------------------------
  // Each program embeds its own per-mode usage docs (parameter meanings, ranges,
  // units, "may vary over time" = breakpoint-able). We surface them by running
  // the program with just its mode tokens — CDP prints that mode's usage and
  // exits — then cache the text. No duplication; always matches the binary.
  const helpCache = new Map();
  function fetchHelp(program, mode) {
    const key = program + ' ' + mode.join(' ');
    if (!helpCache.has(key)) {
      const get = (toks) => cdp.run(program, toks)
        .then((r) => (r.stdout + r.stderr).trim().replace(/^CDP Release[^\n]*\n+/i, ''))
        .catch(() => '');
      const bad = (t) => !t || /insufficient param|^error:|too few param/im.test(t);
      helpCache.set(key, (async () => {
        let txt = await get(mode);
        if (bad(txt) && mode.length) txt = await get([]);   // fall back to the program's top-level usage
        return txt || '(no help text)';
      })());
    }
    return helpCache.get(key);
  }

  // Curated help for a catalog effect, composed from its own metadata — the blurb,
  // each parameter's friendly label / range / default / authored description, and
  // which parameters accept breakpoint envelopes. This keeps the curated nodes'
  // help at the altitude of their controls, rather than the raw CDP mode usage
  // (which the Raw process node still shows, being the low-level escape hatch).
  // Curated help for a generator, composed from its metadata (blurb, params with
  // ranges/choices/defaults, data box), with CDP's own mode usage appended when
  // the program actually prints it. (newsynth hides per-mode usage behind an
  // interactive menu, so for those only the curated part shows.)
  async function describeGenerator(spec) {
    const out = [];
    if (spec.blurb) out.push(spec.blurb, '');
    for (const p of spec.params || []) {
      const auto = p.env ? ', ↺ automatable' : '';
      if (p.choices) out.push(`${p.label}  (${p.choices.map(([l]) => l).join(' / ')}${auto})`);
      else out.push(`${p.label}  (${p.min}…${p.max}, default ${p.default}${auto})`);
    }
    if (!(spec.params || []).length) out.push('No adjustable parameters.');
    if (spec.data) out.push('', `Data — ${spec.data.label}`);
    // Where the catalog pins an argument, CDP's usage below still describes the
    // default we're overriding — so this has to sit between the two.
    if (spec.notes) out.push('', `Note: ${spec.notes}`);
    const usage = await fetchHelp(spec.program, spec.mode || []);
    if (usage && !/\(no help text\)|insufficient param|too few param|^error:/im.test(usage)) {
      out.push('', '— CDP usage —', usage);
    }
    return out.join('\n').trim();
  }
  function describeEffect(eff) {
    const out = [];
    if (eff.blurb) out.push(eff.blurb, '');
    const envs = ENVELOPE_PARAMS[eff.id] || [];
    for (const p of eff.params || []) {
      const auto = envs.includes(p.name) ? ', ↺ automatable' : '';
      out.push(`${p.label}  (${p.min}…${p.max}, default ${p.default}${auto})`);
      if (p.help) out.push('  ' + p.help);
      out.push('');
    }
    if (!(eff.params || []).length) out.push('No adjustable parameters.', '');
    const notes = [];
    if (eff.domain === 'spectral' && !eff.pipeline) notes.push('Spectral: wrapped in pvoc anal → synth.');
    if (eff.pipeline) notes.push('Takes ordinary audio — the spectral/pitch analysis happens internally.');
    if (eff.mono) notes.push('Mono program — stereo is processed per channel.');
    if (eff.inputs >= 2) notes.push('Needs a second sound on the in2 input.');
    if (eff.multiOut) notes.push('Produces a bank of sounds — wire its ▣ output to a Pick node or an Output.');
    if (eff.variadicInputs || eff.mixChain?.multiInput) notes.push('Takes extra sounds on its bank input (from a Gather node or a multi-output effect); with nothing on "in", the bank\'s first sound is the main input.');
    if (eff.setsChannels) notes.push('Sets its own output channel count (may be multichannel), regardless of the input.');
    if (notes.length) out.push(notes.join('\n'));
    return out.join('\n').trim();
  }
  // "Unlock ranges" (right-click the title bar). The catalog's min/max are a
  // curated span — the musically useful part of what the program accepts, sized
  // to give a slider worthwhile travel — and are usually a good deal narrower
  // than CDP's own limits. Unlocked, a row widens to the engine limit the catalog
  // records (hardMin/hardMax) or, where it records none, simply stops clamping:
  // typed values pass through and an argument the program refuses fails at run
  // time with CDP's own message. Re-locking pulls strays back inside.
  // Sibling-derived bounds (minOf/maxOf) are enforced either way — those encode
  // constraints CDP genuinely rejects rather than taste.
  function makeUnlocker(n, refreshAll) {
    return (on) => {
      n.state.unlocked = !!on;
      n.el?.classList.toggle('unlocked', !!on);
      refreshAll();       // re-bound every row; on re-lock this is what clamps
      markDirty();
    };
  }

  // ---- SAF spatial nodes ------------------------------------------------------
  function spatialRow(label, ...kids) {
    return el('div', { style: 'display:flex;align-items:center;gap:8px;margin:6px 0' },
      el('label', { textContent: label, style: 'min-width:6.8rem' }),
      ...kids);
  }
  function spatialNum(n, key, label, opts = {}) {
    const nf = numField({ value: n.spatial[key], width: opts.width || '4.2rem', min: opts.min ?? -360, max: opts.max ?? 360, step: opts.step ?? 1 }, (v) => {
      n.spatial[key] = v;
      markDirty();
    });
    return spatialRow(label, nf.wrap);
  }
  // Pre-schema-2 patches stored start/end angles and a matching linear envelope;
  // fold those into a plain value and drop the redundant envelope.
  function legacySpatialValue(init, startKey, endKey, fallback = 0) {
    if (init?.[startKey] == null && init?.[endKey] == null) return fallback;
    return Number(init[startKey] ?? init[endKey] ?? fallback);
  }
  function legacySpatialBounds(init, startKey, endKey, fallback = null) {
    if (init?.[startKey] != null && init?.[endKey] != null) return [Number(init[startKey]), Number(init[endKey])];
    return init?.schemaVersion == null ? fallback : null;
  }
  function isLegacySpatialEnvelope(env, bounds) {
    if (!env || !bounds) return false;
    const [a, b] = bounds;
    const text = String(env.text || '').trim().replace(/\s+/g, ' ');
    return env.vnorm === false && env.tnorm !== false && text === `0 ${a} 1 ${b}`;
  }
  function spatialPositionState(init = null, legacyDefaults = {}) {
    const st = init?.state || init || {};
    const values = {
      azimuth: Number(st?.values?.azimuth ?? init?.azimuth ?? legacySpatialValue(init, 'startAzimuth', 'endAzimuth', 0)),
      elevation: Number(st?.values?.elevation ?? init?.elevation ?? legacySpatialValue(init, 'startElevation', 'endElevation', 0)),
    };
    const envs = { ...(st?.envs || {}) };
    if (isLegacySpatialEnvelope(envs.azimuth, legacySpatialBounds(init, 'startAzimuth', 'endAzimuth', legacyDefaults.azimuth))) delete envs.azimuth;
    if (isLegacySpatialEnvelope(envs.elevation, legacySpatialBounds(init, 'startElevation', 'endElevation', legacyDefaults.elevation))) delete envs.elevation;
    return { values, envs, envsOff: { ...(st?.envsOff || {}) } };
  }
  function spatialParamState(params, init = null) {
    const st = init?.state || init || {};
    const values = {};
    for (const p of params) values[p.name] = Number(st?.values?.[p.name] ?? init?.[p.name] ?? p.default ?? 0);
    return { values, envs: { ...(st?.envs || {}) }, envsOff: { ...(st?.envsOff || {}) } };
  }
  function spatialSettings(init = {}) {
    const {
      state: _state, simd: _simd,
      startAzimuth: _sa, endAzimuth: _ea, startElevation: _se, endElevation: _ee,
      ...rest
    } = init || {};
    return rest;
  }
  // Automatable angle rows (∿ envelope + breakpoint socket), laid out like an
  // effect's parameter grid. Returns the installer for the inline sockets, which
  // must run after makeWindow (makePort needs the window).
  function appendSpatialParamRows(n, body, params) {
    n.spatialParams = params;
    const driven = {};
    const sockets = [];
    const grid = paramGrid();
    body.appendChild(grid);
    for (const p of params) {
      const { row, setDriven, refreshEnv } = paramRow(n.state, p, { canEnv: true, dur: 1.5, onChange: markDirty,
        fullScreen: (name) => openEnvelopeEditor(envKey(n.id, name)) });
      registerEnv(n.id, p.name, refreshEnv);
      grid.appendChild(row);
      n.paramPorts.push({ name: 'param:' + p.name, kind: 'breakpoint', label: p.label });
      driven[p.name] = setDriven;
      sockets.push({ name: 'param:' + p.name, row });
    }
    fitParamGrid(grid);
    n.setParamDriven = (portName, on) => driven[portName.slice('param:'.length)]?.(on);
    return () => {
      for (const s of sockets) {
        const g = makePort(n, { name: s.name, kind: 'breakpoint', label: s.name.slice(6) }, 'in');
        g.classList.add('rowport');
        s.row.querySelector('.prow-label').prepend(g);
        if (inEdge(patch, n.id, s.name)) n.setParamDriven(s.name, true);
      }
    };
  }
  // Several numbers on one row (room size, a position), each with a title tooltip.
  function spatialNums(n, keys, label, opts = {}) {
    const fields = keys.map(([key, tip]) => {
      const nf = numField({ value: n.spatial[key], width: opts.width || '3rem', min: opts.min ?? 0, max: opts.max ?? 1, step: opts.step ?? 0.01 }, (v) => {
        n.spatial[key] = v;
        markDirty();
      });
      nf.wrap.title = tip;
      return nf.wrap;
    });
    return spatialRow(label, ...fields);
  }
  function spatialSelect(n, key, label, options) {
    const sel = el('select', {});
    for (const [value, text] of options) sel.appendChild(el('option', { value, textContent: text }));
    sel.value = String(n.spatial[key]);
    sel.onchange = () => { n.spatial[key] = Number.isNaN(Number(sel.value)) ? sel.value : Number(sel.value); markDirty(); };
    const row = spatialRow(label, sel);
    const gs = gemSelect(sel);   // sel needs its parent first: gemSelect inserts the trigger after it
    return { row, sel, sync: gs.sync };
  }
  function spatialOrderInput(n) {
    const order = el('input', { type: 'text', value: n.spatial.order ?? '', placeholder: 'auto', style: 'width:4.2rem' });
    order.oninput = () => { n.spatial.order = order.value.trim(); markDirty(); };
    return spatialRow('Order', order);
  }
  function spatialHrirInput(n) {
    const hrir = el('input', { type: 'text', value: n.spatial.hrirUrl || SAF_DEFAULT_HRIR_URL, spellcheck: false, style: 'width:100%' });
    hrir.oninput = () => { n.spatial.hrirUrl = hrir.value.trim() || SAF_DEFAULT_HRIR_URL; markDirty(); };
    return el('div', { style: 'margin:6px 0' },
      el('label', { textContent: 'HRIR URL', style: 'display:block;margin-bottom:3px' }),
      hrir);
  }
  function spatialLayoutControls(n) {
    const sel = el('select', {});
    for (const [value, text] of [['stereo', 'Stereo'], ['quad', 'Quad'], ['octagon', 'Octagon'], ['custom', 'Custom']]) {
      sel.appendChild(el('option', { value, textContent: text }));
    }
    sel.value = n.spatial.layout || 'stereo';
    const textarea = el('textarea', {
      rows: 3, spellcheck: false,
      value: n.spatial.speakerText || SPATIAL_LAYOUTS[n.spatial.layout] || SPATIAL_LAYOUTS.stereo,
      style: 'width:100%;margin-top:4px',
    });
    const row = spatialRow('Layout', sel);
    const gs = gemSelect(sel);
    sel.onchange = () => {
      n.spatial.layout = sel.value;
      if (SPATIAL_LAYOUTS[sel.value]) {
        n.spatial.speakerText = SPATIAL_LAYOUTS[sel.value];
        textarea.value = n.spatial.speakerText;
      }
      markDirty();
    };
    textarea.oninput = () => {
      n.spatial.layout = 'custom';
      n.spatial.speakerText = textarea.value;
      sel.value = 'custom';
      gs.sync();
      markDirty();
    };
    return el('div', { style: 'margin:6px 0' },
      row,
      el('div', { class: 'muted', style: 'font-size:13px;margin-bottom:2px', textContent: 'azimuth/elevation pairs, degrees' }),
      textarea);
  }
  function spatialBlurb(text) {
    return el('div', { class: 'muted', style: 'font-size:14px;margin-bottom:6px;max-width:260px', textContent: text });
  }
  function spatialNode(type, defaults, init, state) {
    const n = { id: patch.nextId(), type, ...cascadePos(),
      spatial: { ...defaults, ...spatialSettings(init), schemaVersion: SPATIAL_SCHEMA_VERSION },
      inPorts: [{ name: 'in', kind: 'audio' }], outPort: { name: 'out', kind: 'audio' }, paramPorts: [] };
    if (state) n.state = state;
    return n;
  }
  function spawnSpatialVbap(init = null) {
    const n = spatialNode('spatialVbap', VBAP_DEFAULT, init, spatialPositionState(init));
    const dim = spatialSelect(n, 'dimension', 'Dimension', [['0', 'Auto'], ['2', '2D'], ['3', '3D']]);
    const body = el('div', {},
      spatialBlurb('Mono input to multichannel speaker feeds using SAF VBAP.'),
      spatialLayoutControls(n),
      dim.row);
    const installSockets = appendSpatialParamRows(n, body, SPATIAL_POSITION_PARAMS);
    body.append(spatialNum(n, 'updateIntervalMs', 'Update ms', { min: 1, max: 5000, step: 1 }));
    makeWindow(n, SPATIAL_TITLES[n.type], body, { manual: true, dragOut: retainRenderedAudio(n, 'vbap') });
    installSockets();
    return n;
  }
  function spawnSpatialBinauralPanner(init = null) {
    const n = spatialNode('spatialBinauralPanner', BINAURAL_PANNER_DEFAULT, init, spatialPositionState(init));
    const body = el('div', {},
      spatialBlurb('Mono input to stereo binaural output using interpolated external SAF HRIRs.'),
      spatialHrirInput(n));
    const installSockets = appendSpatialParamRows(n, body, SPATIAL_POSITION_PARAMS);
    body.append(spatialNum(n, 'updateIntervalMs', 'Update ms', { min: 1, max: 5000, step: 1 }));
    makeWindow(n, SPATIAL_TITLES[n.type], body, { manual: true, dragOut: retainRenderedAudio(n, 'binaural') });
    installSockets();
    return n;
  }
  function spawnSpatialHoaEncode(init = null) {
    const n = spatialNode('spatialHoaEncode', HOA_ENCODE_DEFAULT, init, spatialPositionState(init, { azimuth: [-30, 30], elevation: [0, 0] }));
    const norm = spatialSelect(n, 'norm', 'Norm', [['1', 'ACN/SN3D'], ['0', 'ACN/N3D']]);
    const body = el('div', {},
      spatialBlurb('Mono input to HOA channels using SAF real spherical harmonics.'),
      spatialNum(n, 'order', 'Order', { min: 0, max: 10, step: 1 }),
      norm.row);
    const installSockets = appendSpatialParamRows(n, body, SPATIAL_POSITION_PARAMS);
    makeWindow(n, SPATIAL_TITLES[n.type], body, { manual: true, dragOut: retainRenderedAudio(n, 'hoa') });
    installSockets();
    return n;
  }
  function spawnSpatialHoaRotate(init = null) {
    const n = spatialNode('spatialHoaRotate', HOA_ROTATE_DEFAULT, init, spatialParamState(SPATIAL_ROTATION_PARAMS, init));
    const rotation = spatialSelect(n, 'rollPitchYaw', 'Rotation', [['0', 'Yaw/Pitch/Roll'], ['1', 'Roll/Pitch/Yaw']]);
    const body = el('div', {},
      spatialBlurb('HOA input to rotated HOA output using SAF spherical-harmonic rotation.'),
      spatialOrderInput(n),
      rotation.row);
    const installSockets = appendSpatialParamRows(n, body, SPATIAL_ROTATION_PARAMS);
    makeWindow(n, SPATIAL_TITLES[n.type], body, { manual: true, dragOut: retainRenderedAudio(n, 'hoa-rotate') });
    installSockets();
    return n;
  }
  function spawnSpatialHoaBinaural(init = null) {
    const n = spatialNode('spatialHoaBinaural', HOA_BINAURAL_DEFAULT, init, null);
    const norm = spatialSelect(n, 'norm', 'Norm', [['1', 'ACN/SN3D'], ['0', 'ACN/N3D']]);
    const body = el('div', {},
      spatialBlurb('HOA input to stereo binaural output using an external SAF HRIR asset.'),
      spatialOrderInput(n),
      norm.row,
      spatialHrirInput(n));
    makeWindow(n, SPATIAL_TITLES[n.type], body, { manual: true, dragOut: retainRenderedAudio(n, 'hoa-binaural') });
    return n;
  }
  function spawnSpatialHoaDecode(init = null) {
    const n = spatialNode('spatialHoaDecode', HOA_DECODE_DEFAULT, init, null);
    const norm = spatialSelect(n, 'norm', 'Norm', [['1', 'ACN/SN3D'], ['0', 'ACN/N3D']]);
    const body = el('div', {},
      spatialBlurb('HOA input to speaker feeds using SAF SAD decoding.'),
      spatialLayoutControls(n),
      spatialOrderInput(n),
      norm.row);
    makeWindow(n, SPATIAL_TITLES[n.type], body, { manual: true, dragOut: retainRenderedAudio(n, 'hoa-decode') });
    return n;
  }
  function spawnSpatialConvolver(init = null) {
    const n = spatialNode('spatialConvolver', CONVOLVER_DEFAULT, init, null);
    n.inPorts.push({ name: 'ir', kind: 'audio', label: 'impulse response' });
    const normalise = spatialSelect(n, 'normalise', 'IR level', [['1', 'Normalised'], ['0', 'As recorded']]);
    const body = el('div', {},
      spatialBlurb('Convolves the input with an impulse response cabled into the second (IR) input — reverbs, cabinets, rooms.'),
      spatialNum(n, 'wet', 'Wet', { min: 0, max: 4, step: 0.01 }),
      spatialNum(n, 'dry', 'Dry', { min: 0, max: 4, step: 0.01 }),
      normalise.row);
    makeWindow(n, SPATIAL_TITLES[n.type], body, { manual: true, dragOut: retainRenderedAudio(n, 'convolved') });
    return n;
  }

  function spawnSpatialRoom(init = null) {
    const n = spatialNode('spatialRoom', ROOM_DEFAULT, init, spatialParamState(SPATIAL_ROOM_PARAMS, init));
    const material = spatialSelect(n, 'material', 'Surfaces', Object.entries(ROOM_MATERIALS).map(([k, m]) => [k, m.label]));
    const norm = spatialSelect(n, 'norm', 'Norm', [['1', 'ACN/SN3D'], ['0', 'ACN/N3D']]);
    const body = el('div', {},
      spatialBlurb('A mono source in a shoebox room, heard by an ambisonic microphone. SAF image-source model.'),
      spatialNums(n, [['length', 'Length (m), back to front'], ['width', 'Width (m), right to left'], ['height', 'Height (m)']],
        'Room (m)', { min: 1, max: 100, step: 0.1 }),
      material.row,
      spatialNum(n, 'irTime', 'Reverb (s)', { min: 0.05, max: 3, step: 0.05 }),
      spatialNums(n, [['listenerX', 'Listener X: back wall 0 → front wall 1'], ['listenerY', 'Listener Y: right wall 0 → left wall 1'], ['listenerZ', 'Listener Z: floor 0 → ceiling 1']],
        'Listener'),
      spatialNum(n, 'order', 'HOA order', { min: 0, max: 7, step: 1 }),
      norm.row);
    const installSockets = appendSpatialParamRows(n, body, SPATIAL_ROOM_PARAMS);
    makeWindow(n, SPATIAL_TITLES[n.type], body, { manual: true, dragOut: retainRenderedAudio(n, 'room') });
    installSockets();
    return n;
  }

  function spawnTransform(effectId, init = null) {
    const eff = byId[effectId];
    const pos = cascadePos();
    // Spectral effects carry .ana on their cables (use PVOC Analyse/Resynth nodes
    // to get in/out of the spectral domain); sound effects carry audio. pipeline
    // effects analyse internally — audio in/out despite domain:'spectral'.
    const kind = eff.domain === 'spectral' && !eff.pipeline ? 'spectral' : 'audio';
    const state = init ? { values: { ...init.values }, envs: { ...init.envs }, envsOff: { ...init.envsOff }, unlocked: !!init.unlocked } : { values: {}, envs: {}, envsOff: {} };
    const n = { id: patch.nextId(), type: 'transform', effectId, ...pos, state,
      inPorts: [{ name: 'in', kind }], outPort: { name: 'out', kind: eff.multiOut ? 'bank' : kind }, paramPorts: [] };
    if (eff.inputs >= 2) n.inPorts.push({ name: 'in2', kind });
    // Multi-input effects (rejoin, multimix, panorama…) take their extra sounds
    // as a bank: cable a multi-output effect or a Gather node into it.
    if (eff.variadicInputs || eff.mixChain?.multiInput) n.inPorts.push({ name: 'bank', kind: 'bank', label: 'extra sounds' });
    const body = el('div', {});
    if (eff.blurb) body.appendChild(el('div', { class: 'muted', style: 'font-size:14px;margin-bottom:6px', textContent: eff.blurb }));
    const driven = {};         // paramName -> setDriven(on)
    const sockets = [];        // {name, row} for envelope-capable params
    // A few parameters are bounded by a sibling (a spatialisation centre by the
    // channel count, isolate's minimum segment by its splice). Changing one has
    // to re-bound the others, so every row re-checks its range after any edit.
    const refreshers = [];
    // isolate's thresholds bound each other, so one pass can leave a value still
    // out of range; iterate to a fixed point (bounded — these settle in two).
    const refreshAll = () => {
      for (let pass = 0; pass < 4; pass++) {
        let moved = false;
        for (const fn of refreshers) if (fn()) moved = true;
        if (!moved) return;
      }
    };
    const onParamChange = () => { refreshAll(); markDirty(); };
    const grid = paramGrid();
    if ((eff.params || []).length) body.appendChild(grid);
    for (const p of eff.params || []) {
      const canEnv = (ENVELOPE_PARAMS[effectId] || []).includes(p.name);
      const { row, setDriven, refreshRange, refreshEnv } = paramRow(n.state, p, { canEnv, dur: 1.5, onChange: onParamChange, unlocked: () => !!n.state.unlocked, fullScreen: (name) => openEnvelopeEditor(envKey(n.id, name)) });
      registerEnv(n.id, p.name, refreshEnv);
      if (refreshRange) refreshers.push(refreshRange);
      grid.appendChild(row);
      if (canEnv) {
        n.paramPorts.push({ name: 'param:' + p.name, kind: 'breakpoint', label: p.label });
        driven[p.name] = setDriven;
        sockets.push({ name: 'param:' + p.name, row });
      }
    }
    if (!(eff.params || []).length) body.appendChild(el('div', { class: 'muted', style: 'font-size:14px', textContent: 'No adjustable parameters' }));
    else fitParamGrid(grid);
    n.setParamDriven = (portName, on) => driven[portName.slice('param:'.length)]?.(on);
    if ((eff.params || []).length) n.setUnlocked = makeUnlocker(n, refreshAll);
    // A multi-output effect has no single sound to hang off the title bar: its
    // files appear as a bank list in the body once it has run, each row draggable
    // on its own. Ordinary audio effects get the title-bar handle instead;
    // spectral ones get neither (a .ana frame isn't a sound you can drop).
    let opts = { help: () => describeEffect(eff) };
    if (eff.multiOut) {
      const bankList = makeBankList(() => n.name || eff.label);
      n.transportDispose = bankList.dispose;   // removeNode drops the player listener
      n.setBankResult = (res) => { n.bankResult = res; bankList.render(res); };
      body.appendChild(bankList.el);
    } else if (kind === 'audio') {
      opts.dragOut = retainRenderedAudio(n, eff.label);
    }
    makeWindow(n, eff.label, body, opts);
    if (n.state.unlocked) n.el.classList.add('unlocked');   // restored from a saved patch
    // Inline breakpoint sockets: a visible ○ at the start of each automatable row.
    for (const s of sockets) {
      const g = makePort(n, { name: s.name, kind: 'breakpoint', label: s.name.slice(6) }, 'in');
      g.classList.add('rowport');
      s.row.querySelector('.prow-label').prepend(g);   // the label cell anchors it
    }
    return n;
  }

  // Breakpoint window: the shared envelope editor with one breakpoint output port
  // (cable it to a parameter's socket). Default is normalised 0..1, scaled to the
  // target's range + duration at run time; switch to absolute (real) values with
  // the 0–1/real button.
  function spawnBreakpoint(init = null) {
    const pos = cascadePos();
    const n = { id: patch.nextId(), type: 'breakpoint', ...pos,
      bp: init?.text != null ? { ...axisFlags(init), text: init.text } : { vnorm: true, tnorm: true, text: '0 0.15\n0.5 1\n1 0.15' },
      inPorts: [], outPort: { name: 'out', kind: 'breakpoint' } };
    const editor = makeEnvelopeEditor({ range: null, dur: 1, get: () => n.bp, set: (e) => { n.bp = e; }, onChange: markDirty,
      fullScreen: () => openEnvelopeEditor(envKey(n.id, 'bp')) });
    registerEnv(n.id, 'bp', editor.refresh);
    const help = [
      'BREAKPOINT ENVELOPE',
      '',
      'A curve that automates a parameter over time.',
      '',
      'GRAPH view: drag a node · dbl-click empty space to add ·',
      '            dbl-click a node to remove.',
      'TABLE view (▤ / ⊞): one "time value" pair per line.',
      '⤢ opens every envelope in the patch full-screen, over a',
      '  waveform of your choosing (also View ▸ Envelope editor).',
      '',
      'The value (y) and time (x) axes are independent:',
      '',
      'y 0–1 / y val  — value axis:',
      '  0–1  = normalised, scaled to each target\'s range',
      '         at run time (reusable on any parameter).',
      '  val  = absolute values, passed through unchanged.',
      '',
      'x 0–1 / x SEC / x BEAT  — time axis:',
      '  0–1  = normalised, scaled to the sound\'s duration.',
      '  SEC  = absolute seconds.',
      '  BEAT = tempo beats (snaps to the grid; set 1/4…1/32).',
      '',
      'Cable the output (○) into a parameter\'s breakpoint input.',
    ].join('\n');
    makeWindow(n, 'Breakpoint', el('div', {}, editor.el), { help: () => Promise.resolve(help) });
    requestAnimationFrame(editor.refresh);
    return n;
  }

  function spawnRaw(init = null) {
    const pos = cascadePos();
    const n = { id: patch.nextId(), type: 'rawTransform', ...pos, raw: { program: 'modify', args: '$IN $OUT', data: '' },
      inPorts: [{ name: 'in', kind: 'audio' }, { name: 'in2', kind: 'audio' }], outPort: { name: 'out', kind: 'audio' } };
    const sel = el('select', {});
    for (const p of programList) { const o = el('option', { value: p, textContent: spectralSet.has(p) ? `${p}  (spectral)` : p }); sel.appendChild(o); }
    if (programList.includes('modify')) sel.value = 'modify';
    const args = el('input', { type: 'text', value: exampleFor(sel.value), style: 'width:100%;margin-top:6px' });
    args.oninput = () => { n.raw.args = args.value; markDirty(); };
    n.raw.args = args.value;
    sel.onchange = () => { n.raw.program = sel.value; args.value = exampleFor(sel.value); n.raw.args = args.value; markDirty(); n.refreshHelp?.(); };
    n.raw.program = sel.value;
    const data = el('textarea', { class: 'node-data', rows: 3, spellcheck: false, placeholder: '$DATA breakpoints / data', style: 'width:100%;margin-top:6px' });
    data.oninput = () => { n.raw.data = data.value; markDirty(); };
    const dataEdit = textEditButton({
      title: 'Raw CDP — $DATA',
      get: () => data.value,
      apply: (text) => { data.value = text; n.raw.data = text; markDirty(); },
    });
    const hint = el('div', { class: 'muted', style: 'font-size:13px;margin-top:4px;display:flex;align-items:center;gap:6px' },
      el('span', { style: 'flex:1', html: '$IN $OUT audio · $ANA $OUTANA spectral · $DATA the box' }), dataEdit);
    const body = el('div', {}, sel, args, hint, data);
    const gs = gemSelect(sel);   // body gives sel a parent, so gemSelect's `sel.after(trigger)` lands
    if (init) {
      n.raw = { program: init.program, args: init.args, data: init.data || '' };
      if (programList.includes(init.program)) { sel.value = init.program; gs.sync(); }
      args.value = init.args; data.value = n.raw.data;
    }
    // The leading literal tokens of the current args select the program's mode
    // (e.g. 'speed' from 'speed 2 $IN $OUT -7'), so help follows the dropdown.
    const rawMode = () => {
      const out = [];
      for (const t of (n.raw.args || '').trim().split(/\s+/)) {
        if (!t || t.startsWith('$') || /^-?\d/.test(t)) break;
        out.push(t);
      }
      return out;
    };
    makeWindow(n, 'Raw CDP process', body, { help: () => fetchHelp(n.raw.program, rawMode()), dragOut: retainRenderedAudio(n, 'raw') });
    return n;
  }

  // PVOC Analyse (audio→spectral) / Resynthesise (spectral→audio) — the bridges
  // in and out of the spectral domain, so spectral effects chain on .ana cables.
  function spawnPvoc(which) {
    const anal = which === 'anal';
    const pos = cascadePos();
    const n = { id: patch.nextId(), type: anal ? 'pvocAnalyse' : 'pvocResynth', ...pos,
      inPorts: [{ name: 'in', kind: anal ? 'audio' : 'spectral' }],
      outPort: { name: 'out', kind: anal ? 'spectral' : 'audio' } };
    const body = el('div', { class: 'muted', style: 'font-size:14px;max-width:190px',
      textContent: anal ? 'Audio → spectral. Feed spectral processes, then Resynthesise.'
                        : 'Spectral → audio. Ends a spectral chain.' });
    if (anal) {
      // Show the patch's analysis settings on the node that applies them, and
      // keep the line current when they change (Options ▸ Spectral analysis).
      const info = el('div', { style: 'margin-top:4px', title: 'Set in Options ▸ Spectral analysis — one setting for the whole patch' });
      const show = () => { info.textContent = pvocLabel(); };
      body.appendChild(info);
      show();
      addEventListener('pvocchange', show);
      n.pvocDispose = () => removeEventListener('pvocchange', show);
    }
    // Only Resynthesise ends in audio — an Analyse node's output is spectral, so
    // there's nothing draggable to offer there.
    makeWindow(n, anal ? 'PVOC Analyse' : 'PVOC Resynthesise', body,
      anal ? {} : { dragOut: retainRenderedAudio(n, 'resynth') });
    return n;
  }

  // Pick: take one sound out of a bank (a multi-output effect's set of files) so
  // it can be auditioned and processed like any ordinary audio signal.
  function spawnPick(init = null) {
    const pos = cascadePos();
    const n = { id: patch.nextId(), type: 'pick', ...pos,
      state: { values: { index: Math.max(1, Math.round(Number(init?.values?.index) || 1)) }, envs: {} },
      inPorts: [{ name: 'in', kind: 'bank' }], outPort: { name: 'out', kind: 'audio' } };
    const body = el('div', {});
    body.appendChild(el('div', { class: 'muted', style: 'font-size:14px;margin-bottom:6px;max-width:200px', textContent: 'Take one sound from a bank.' }));
    const { row } = paramRow(n.state, { name: 'index', label: 'Item', min: 1, max: 64, default: 1, step: 1,
      help: 'Which sound of the bank to pass through (1 = first). Out-of-range picks the last.' }, { onChange: markDirty });
    body.appendChild(fitParamGrid(el('div', { class: 'prows' }, row)));
    const info = el('div', { class: 'muted', style: 'font-size:13px;margin:4px 0', textContent: 'not run yet' });
    // Fed by the runner: the upstream bank tells us how many sounds it holds.
    n.setBankInfo = (bank) => {
      const i = Math.min(bank.outputs.length, Math.max(1, Math.round(Number(n.state.values.index) || 1)));
      info.textContent = `item ${i} of ${bank.outputs.length}` + (bank.names?.[i - 1] ? ` — ${bank.names[i - 1]}` : '');
    };
    n.setPreviewWav = (bytes) => { n.previewWav = bytes; transport.setEnabled(true); n.setDraggable(true); };
    const transport = makeTransport(() => n.previewWav);
    n.transportDispose = transport.dispose;
    const audBtn = el('button', { class: 'secondary', type: 'button', textContent: '▶ Audition',
      title: 'Render up to this node and play the picked sound' });
    audBtn.onclick = async () => {
      audBtn.disabled = true;
      try {
        const res = await runner.run(patch, n.id);   // fires setPreviewWav via the runner callback
        if (res?.bytes) { n.previewWav = res.bytes; transport.setEnabled(true); n.setDraggable(true); transport.play(); }
      } catch (e) { logError('error: ' + e.message); }
      finally { audBtn.disabled = false; }
    };
    body.appendChild(info);
    body.appendChild(el('div', {}, audBtn, transport.wrap));
    makeWindow(n, 'Pick', body, { dragOut: { getWav: () => n.previewWav, getName: () => n.name || 'pick' } });
    return n;
  }

  // Gather: collect several sounds into one bank cable — the way to hand a set of
  // sources to a multi-input effect (multimix, panorama, rejoin) without a cable
  // per input on the effect itself.
  function spawnGather(init = null) {
    const pos = cascadePos();
    const count = Math.min(64, Math.max(2, Math.round(Number(init?.inputs) || 2)));
    const n = { id: patch.nextId(), type: 'gather', ...pos,
      inPorts: Array.from({ length: count }, (_, i) => ({ name: 'in' + (i + 1), kind: 'audio' })),
      outPort: { name: 'out', kind: 'bank' } };
    const body = el('div', {});
    body.appendChild(el('div', { class: 'muted', style: 'font-size:14px;margin-bottom:6px;max-width:200px', textContent: 'Collect sounds into a bank (top socket first).' }));
    const addBtn = el('button', { class: 'secondary', type: 'button', textContent: '+ input' });
    const delBtn = el('button', { class: 'secondary', type: 'button', textContent: '− input', title: 'Remove the last (uncabled) input' });
    addBtn.onclick = () => {
      const p = { name: 'in' + (n.inPorts.length + 1), kind: 'audio' };
      n.inPorts.push(p);
      n.portsIn.appendChild(makePort(n, p, 'in'));
      syncPortHeight(n); updateCablesFor(n.id); markDirty();
    };
    delBtn.onclick = () => {
      if (n.inPorts.length <= 2) return;
      const last = n.inPorts[n.inPorts.length - 1];
      if (inEdge(patch, n.id, last.name)) { log('disconnect the last input first'); return; }
      n.inPorts.pop();
      n.portEl[last.name]?.remove(); delete n.portEl[last.name];
      syncPortHeight(n); updateCablesFor(n.id); markDirty();
    };
    body.appendChild(el('div', {}, addBtn, delBtn));
    // Once run, the collected sounds list themselves — so a gathered set can be
    // auditioned and its files dragged out without a Pick node per item.
    const bankList = makeBankList(() => n.name || 'gather');
    n.transportDispose = bankList.dispose;
    n.setBankResult = (res) => { n.bankResult = res; bankList.render(res); };
    body.appendChild(bankList.el);
    makeWindow(n, 'Gather', body);
    return n;
  }

  function spawnOutput(init = null) {
    // The Output renders the patch, so it lives on the main patch: inside a
    // sub-patcher, an Outlet is what carries a signal out.
    if ((spawnInto !== undefined ? spawnInto : viewScope) != null) {
      log('Output windows live on the main patch — inside a sub-patcher, add an Outlet');
      return null;
    }
    const pos = cascadePos();
    const n = { id: patch.nodes.size ? patch.nextId() : 'out', type: 'output', ...pos,
      inPorts: [{ name: 'in', kind: 'audio', accepts: ['audio', 'bank'] }], outPort: null,
      result: null, bankResult: null, waveCache: init?.wave || null };
    const wave = el('canvas', { style: 'height:70px' });
    attachWaveZoom(wave, () => n.result, 'Output', null, () => n.waveCache);
    // Bank results (multi-output effects) render as a file list instead of the
    // single-WAV waveform/transport — each sound plays, saves and drags individually.
    const bankList = makeBankList(() => n.name || 'output');
    const transport = makeTransport(() => n.result);
    n.transportDispose = () => { transport.dispose(); bankList.dispose(); };
    const saveBtn = el('button', { class: 'secondary', type: 'button', textContent: '↓ Save', disabled: true });
    // A host WebView that can't write a file gets no Save button — the host's own
    // injected action (e.g. "Apply → Live") is how the result leaves the dialog.
    if (!canSaveFile()) saveBtn.style.display = 'none';
    // Host-injected action buttons land here (empty in a plain browser).
    const actions = el('span', { class: 'output-actions', style: 'display:contents' });
    const runBtn = el('button', { id: 'run', type: 'button', textContent: 'Run' });
    saveBtn.onclick = () => saveWav(n.result, wavFileName(n.name));
    // Mark the rendered result out of date (only meaningful once there is one):
    // star the Run button, shade the window and dim the stale waveform until the
    // next Run. The star is a CSS badge rather than part of the label, so the
    // button keeps its width and nothing below it shifts.
    n.markStale = () => { if ((!n.result && !n.bankResult && !n.waveCache) || n.stale) return; n.stale = true; runBtn.classList.add('stale'); n.el.classList.add('stale'); wave.classList.add('stale'); };
    const showResult = (wav) => {
      n.result = lastResult = wav; n.bankResult = null; n.waveCache = null; lastResultLabel = n.name || '';
      bankList.clear(); wave.style.display = ''; drawWave(wave, wav);
      if (sampler) sampler.setSampleFromWav(wav);   // keep the playable sample current
      nativeSampleWav = wav;
      transport.setEnabled(true); saveBtn.disabled = false; n.setDraggable(true);
      // Prepared eagerly, not on the first pointerdown: in the plugin the bytes
      // cross the bridge first, and the AppKit drag monitor mustn't wait on that.
      ensureNativeDragPrepared(wav, n.name || '', true);
    };
    const doRun = async () => {
      runBtn.disabled = true; runBtn.textContent = 'Running…';
      try {
        // Sources still filling (a reload's store restore, a URL fetch) are
        // awaited by the runner; say so while it's the load we're waiting on.
        const pending = [...patch.nodes.values()].map((x) => x.loading).filter(Boolean);
        if (pending.length) { runBtn.textContent = 'Loading…'; await Promise.all(pending); runBtn.textContent = 'Running…'; }
        const res = await runner.run(patch, n.id);
        n.stale = lastResultStale = false;
        runBtn.classList.remove('stale'); n.el.classList.remove('stale'); wave.classList.remove('stale');
        if (res.kind === 'bank') {
          // A bank has no single WAV: show the file list — where each row carries
          // its own ▶ / ↓ / ⠿ — and park the single-result affordances (waveform,
          // transport, save, the window's drag handle, sampler, host getResult).
          n.result = null; n.bankResult = res;
          lastResult = null; lastResultLabel = '';
          bankList.render(res); wave.style.display = 'none';
          transport.setEnabled(false); saveBtn.disabled = true; n.setDraggable(false);
          log(`done — bank of ${res.outputs.length} sound${res.outputs.length === 1 ? '' : 's'}`);
          return null;
        }
        const wav = res.bytes;
        showResult(wav);
        log('done — ' + wav.length + ' bytes');
        return wav;
      } catch (e) { logError('error: ' + e.message); return null; }
      finally { runBtn.disabled = false; runBtn.textContent = 'Run'; }   // staleness rides on the class, not the label
    };
    runBtn.onclick = doRun;
    n.run = doRun;                 // programmatic Run (spacebar)
    n.play = transport.play;       // programmatic Play of the rendered result
    n.upToDate = () => (!!n.result || !!n.bankResult) && !n.stale;
    const body = el('div', {}, runBtn, wave, bankList.el, el('div', {}, transport.wrap, saveBtn, actions));
    makeWindow(n, 'Output', body, { dragOut: { getWav: () => n.result, getName: () => n.name || 'output' } });
    n.actionsEl = actions;
    applyOutputAction(n);   // populate if a host already registered an action
    if (init?.wavB64) {
      try { showResult(b64ToBytes(init.wavB64)); }
      catch { n.result = null; }
    } else if (n.waveCache) {
      drawWaveCache(wave, n.waveCache);
    }
    if (init?.stale) n.markStale();
    return n;
  }

  // ---- sub-patchers ------------------------------------------------------------
  // A Sub-patcher window holds a network of its own (see graph.js): its ports are
  // the Inlet and Outlet windows inside it. Double-click it (or Open) to edit
  // inside; the breadcrumb goes back up. Made with Edit ▸ Encapsulate.
  const IO_KINDS = ['audio', 'spectral', 'bank', 'breakpoint'];
  const subLabel = (n) => n?.name || 'Sub-patcher';
  const descendantCount = (id) => childrenOf(id).reduce((k, c) => k + (c.type === 'inlet' || c.type === 'outlet' ? 0 : 1) + descendantCount(c.id), 0);
  // Windows remember their size whenever it can be measured (a hidden one reads
  // 0), so a thumbnail or a plan can still size a window on another level.
  const measureNode = (n) => { if (n?.el?.offsetWidth) { n.w = n.el.offsetWidth; n.h = n.el.offsetHeight; } };

  function spawnSubpatch(init = null) {
    const pos = cascadePos();
    const n = { id: patch.nextId(), type: 'subpatch', ...pos, inPorts: [], outPorts: [], outPort: null };
    const thumb = el('canvas', { class: 'sub-thumb', title: 'Double-click to open' });
    const openBtn = el('button', { type: 'button', textContent: 'Open ▸', title: 'Open this sub-patcher to edit what is inside' });
    openBtn.onclick = () => showScope(n.id);
    const info = el('span', { class: 'muted', style: 'font-size:13px' });
    const body = el('div', {}, thumb, el('div', { style: 'display:flex;gap:8px;align-items:center' }, openBtn, info));
    // Double-click the body or the picture to go in (the title bar's
    // double-click is roll-up, as on every window).
    body.addEventListener('dblclick', (e) => {
      if (e.target.closest('button, input, select, textarea')) return;
      e.preventDefault(); e.stopPropagation();
      showScope(n.id);
    });
    n.drawThumb = () => drawSubThumb(n, thumb, info);
    makeWindow(n, 'Sub-patcher', body, { manual: true });
    if (init?.sub) {
      // Children spawn straight onto the sub-patcher's (hidden) level, and the
      // inner cables are laid now rather than next frame, so the sub-patcher's
      // ports exist by the time the caller cables into them.
      const prev = spawnInto;
      spawnInto = n.id;
      try {
        const { idMap } = spawnSpecs(init.sub.nodes || [], (s) => ({ x: s.x || 0, y: s.y || 0 }));
        wireEdges(init.sub.edges, idMap);
      } finally { spawnInto = prev; }
    }
    syncSubPorts(n);
    requestAnimationFrame(() => n.drawThumb());
    return n;
  }

  // An Inlet or Outlet: one port of the sub-patcher it sits in. io.name is the
  // port's stable name (in1, out2…), kept when the window is renamed or moved,
  // so cables on the parent survive; the window's own name labels the port.
  function spawnIo(type, init = null) {
    const scope = spawnInto !== undefined ? spawnInto : viewScope;
    if (scope == null) { log(`${type === 'inlet' ? 'Inlets' : 'Outlets'} go inside a sub-patcher — open one first`); return null; }
    const kind = IO_KINDS.includes(init?.kind) ? init.kind : 'audio';
    const siblings = childrenOf(scope);
    const prefix = type === 'inlet' ? 'in' : 'out';
    const name = init?.name && init.name.startsWith(prefix) && !siblings.some((c) => c.io?.name === init.name) ? init.name : nextIoName(siblings, prefix);
    const pos = cascadePos();
    const n = { id: patch.nextId(), type, ...pos, io: { name, kind },
      inPorts: type === 'outlet' ? [{ name: 'in', kind }] : [],
      outPort: type === 'inlet' ? { name: 'out', kind } : null };
    const body = el('div', { class: 'muted', style: 'font-size:14px;max-width:190px',
      textContent: type === 'inlet' ? `${kind} in, from the sub-patcher’s ${name} socket` : `${kind} out, to the sub-patcher’s ${name} socket` });
    makeWindow(n, type === 'inlet' ? 'Inlet' : 'Outlet', body, { manual: true });
    syncSubPorts(node(scope));
    return n;
  }

  // Rebuild a sub-patcher's sockets from the inlets / outlets inside it — after
  // one is added, removed or renamed, and on leaving its level (they may have
  // been re-ordered). Cables on a socket that has gone are dropped.
  function syncSubPorts(sub) {
    if (!sub?.el || sub.type !== 'subpatch') return;
    const { inPorts, outPorts } = subPorts(childrenOf(sub.id));
    const keepIn = new Set(inPorts.map((p) => p.name)), keepOut = new Set(outPorts.map((p) => p.name));
    for (const e of [...patch.edges]) {
      if ((e.to.node === sub.id && !keepIn.has(e.to.port)) || (e.from.node === sub.id && !keepOut.has(e.from.port))) removeEdge(e);
    }
    if (JSON.stringify([sub.inPorts, sub.outPorts]) === JSON.stringify([inPorts, outPorts])) return;
    sub.inPorts = inPorts; sub.outPorts = outPorts;
    sub.portsIn.innerHTML = ''; sub.portsOut.innerHTML = '';
    for (const k of Object.keys(sub.portEl)) delete sub.portEl[k];
    for (const p of inPorts) sub.portsIn.appendChild(makePort(sub, p, 'in'));
    for (const p of outPorts) sub.portsOut.appendChild(makePort(sub, p, 'out'));
    for (const e of patch.edges) {
      if (e.to.node === sub.id) sub.portEl[e.to.port]?.classList.add('full');
      if (e.from.node === sub.id) sub.portEl[e.from.port]?.classList.add('full');
    }
    syncPortHeight(sub);
    requestAnimationFrame(() => updateCablesFor(sub.id));
    persist();
  }

  // The sub-patcher's picture of what it holds, in the spirit of the minimap:
  // its windows as blocks (inlets / outlets solid) joined by their cables,
  // scaled to fit. Windows on a hidden level are drawn at their last measured
  // size.
  function drawSubThumb(sub, cvs, info) {
    const kids = childrenOf(sub.id);
    const inner = kids.filter((c) => c.type !== 'inlet' && c.type !== 'outlet').length;
    info.textContent = `${inner} window${inner === 1 ? '' : 's'} inside`;
    const W = cvs.clientWidth, H = cvs.clientHeight;
    if (!W || !H) return;   // hidden itself — drawn when its level is shown
    const dpr = window.devicePixelRatio || 1;
    cvs.width = Math.round(W * dpr); cvs.height = Math.round(H * dpr);
    const ctx = cvs.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!kids.length) return;
    for (const c of kids) measureNode(c);
    const size = (c) => ({ w: c.w || 220, h: c.h || 120 });
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of kids) {
      const { w, h } = size(c);
      minX = Math.min(minX, c.x); minY = Math.min(minY, c.y); maxX = Math.max(maxX, c.x + w); maxY = Math.max(maxY, c.y + h);
    }
    const pad = 6;
    const sc = Math.min((W - pad * 2) / Math.max(1, maxX - minX), (H - pad * 2) / Math.max(1, maxY - minY), 0.5);
    const ox = (W - (maxX - minX) * sc) / 2, oy = (H - (maxY - minY) * sc) / 2;
    const rect = new Map(kids.map((c) => {
      const { w, h } = size(c);
      return [c.id, { x: ox + (c.x - minX) * sc, y: oy + (c.y - minY) * sc, w: Math.max(3, w * sc), h: Math.max(3, h * sc), io: c.type === 'inlet' || c.type === 'outlet' }];
    }));
    const ink = cssVar('--ink');
    ctx.strokeStyle = ink; ctx.lineWidth = 1;
    ctx.beginPath();
    for (const e of patch.edges) {
      const a = rect.get(e.from.node), b = rect.get(e.to.node);
      if (!a || !b) continue;
      ctx.moveTo(a.x + a.w, a.y + a.h / 2);
      ctx.lineTo(b.x, b.y + b.h / 2);
    }
    ctx.stroke();
    ctx.fillStyle = ink;
    for (const r of rect.values()) {
      ctx.globalAlpha = r.io ? 1 : 0.55;
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }
    ctx.globalAlpha = 1;
  }
  addEventListener('themechange', () => { for (const n of scopeNodes()) n.drawThumb?.(); });

  // ---- moving between levels -------------------------------------------------
  // Each level remembers where you were looking (zoom + scroll), so going in and
  // back out returns you to the same view.
  const scopeViews = new Map();
  const crumbs = el('nav', { class: 'sub-crumbs' });
  crumbs.hidden = true;
  document.body.appendChild(crumbs);
  // The sub-patchers from the main patch down to `id`, outermost first.
  function scopePath(id = viewScope) {
    const path = [];
    for (let s = id; s != null; s = parentOf(node(s))) path.unshift(s);
    return path;
  }
  function renderBreadcrumb() {
    crumbs.replaceChildren();
    crumbs.hidden = viewScope == null;
    if (viewScope == null) return;
    const crumb = (label, id, current) => {
      const b = el('button', { type: 'button', class: 'sub-crumb' + (current ? ' current' : ''), textContent: label });
      if (current) b.disabled = true; else b.onclick = () => showScope(id);
      crumbs.append(b);
    };
    crumb('Main', null, false);
    for (const id of scopePath()) {
      crumbs.append(el('span', { class: 'sub-crumb-sep', textContent: '▸' }));
      crumb(subLabel(node(id)), id, id === viewScope);
    }
  }
  // Show which windows and cables are on the level being viewed.
  function applyScopeVisibility() {
    for (const n of patch.nodes.values()) n.el?.classList.toggle('offscope', !inScope(n));
    for (const e of patch.edges) e.pathEl.style.display = edgeScope(e) === viewScope ? '' : 'none';
  }
  // Go to a level: null is the main patch, else a sub-patcher's id.
  function showScope(id) {
    id = id ?? null;
    if (id !== null && node(id)?.type !== 'subpatch') return;
    if (id === viewScope) return;
    for (const n of scopeNodes()) measureNode(n);   // sizes for the thumbnails, before they hide
    scopeViews.set(viewScope, { zoom, left: desktop.scrollLeft, top: desktop.scrollTop });
    const leaving = viewScope;
    viewScope = id;
    applyScopeVisibility();
    clearSelection(); setFocus(null); hideInsertNow();
    // The sub-patchers being left may have had inlets / outlets moved or renamed.
    for (let s = leaving; s != null; s = parentOf(node(s))) syncSubPorts(node(s));
    const v = scopeViews.get(id);
    if (v) zoom = v.zoom;
    content.style.transform = zoom === 1 ? '' : `scale(${zoom})`;
    growCanvas();
    desktop.scrollLeft = v ? v.left : 0;
    desktop.scrollTop = v ? v.top : 0;
    // Windows drawn while hidden measured nothing: redraw what is now on show.
    redrawAll(); redrawScopes();
    for (const r of envRefreshers.values()) r();
    for (const n of scopeNodes()) n.drawThumb?.();
    renderBreadcrumb();
  }
  // Back to the main patch, forgetting the levels' views — for a new document.
  function resetScope() {
    viewScope = null;
    scopeViews.clear();
    renderBreadcrumb();
  }
  // Undo / redo reload the document, re-minting every id, so the level on
  // screen is remembered as positions: at each level, the index of the
  // sub-patcher among that level's windows (in saved order).
  const levelNodes = (p) => [...patch.nodes.values()].filter((n) => n.type !== 'log' && parentOf(n) === p);
  const scopeIndexPath = () => scopePath().map((id) => levelNodes(parentOf(node(id))).indexOf(node(id)));
  function enterIndexPath(path) {
    let p = null;
    for (const i of path || []) {
      const sub = levelNodes(p)[i];
      if (!sub || sub.type !== 'subpatch') break;
      p = sub.id;
    }
    if (p != null) showScope(p);
  }

  // ---- encapsulate / de-encapsulate ---------------------------------------------
  // Both re-parent the live windows (see subpatch.js for the plans) rather than
  // respawning them, so rendered previews, compiled code devices and their ports
  // and cables come through intact. Each is one undo step.
  function encapsulateSelection() {
    const ids = effectiveSelection().filter((id) => node(id) && node(id).type !== 'log' && inScope(node(id)));
    for (const n of scopeNodes()) measureNode(n);
    const level = scopeNodes().filter((n) => n.type !== 'log');
    const data = {
      nodes: level.map((n) => ({ id: n.id, type: n.type, parent: parentOf(n), x: n.x, y: n.y, w: n.w, h: n.h, label: labelOf(n) })),
      edges: patch.edges.filter((e) => edgeScope(e) === viewScope),
    };
    const plan = planEncapsulate(data, ids, (e) => portKind(node(e.from.node), e.from.port));
    if (!plan.ok) { log('can’t encapsulate: ' + plan.reason); gemAlert(`Can’t encapsulate: ${plan.reason}.`); return null; }
    hideInsertNow();
    const sub = spawnSubpatch();
    for (const e of plan.cut) removeEdge(e);
    for (const id of plan.ids) {
      const n = node(id);
      n.parent = sub.id;
      n.x = plan.moves[id].x; n.y = plan.moves[id].y; n.el.style.left = n.x + 'px'; n.el.style.top = n.y + 'px';
    }
    // Where the selection stood — slid clear of any window still there.
    applyScopeVisibility();
    placeNode(sub, plan.pos.x, plan.pos.y);
    const sym = new Map([['$sub', sub.id]]);
    const prev = spawnInto;
    spawnInto = sub.id;
    try {
      for (const [type, list] of [['inlet', plan.inlets], ['outlet', plan.outlets]]) {
        for (const p of list) {
          const io = spawnIo(type, { name: p.name, kind: p.kind });
          io.x = p.x; io.y = p.y; io.el.style.left = io.x + 'px'; io.el.style.top = io.y + 'px';
          sym.set('$' + p.name, io.id);
        }
      }
    } finally { spawnInto = prev; }
    syncSubPorts(sub);
    applyScopeVisibility();
    const ref = (r) => ({ node: sym.get(r.node) || r.node, port: r.port });
    for (const e of plan.add) addEdge(ref(e.from), ref(e.to));
    setSelection([sub.id]);
    growCanvas();
    requestAnimationFrame(() => { sub.drawThumb(); redrawAll(); });
    recordHistory();
    // Publish the finished graph. The last autosave queued along the way may
    // predate the re-parenting (with no boundary cables, nothing after it
    // queues another), and it would land last and undo the encapsulation.
    persist();
    log(`encapsulated ${plan.ids.length} window${plan.ids.length === 1 ? '' : 's'} — ${plan.inlets.length} in, ${plan.outlets.length} out (double-click it to open)`);
    return sub;
  }
  function deencapsulateSelection() {
    const subs = effectiveSelection().map(node).filter((n) => n?.type === 'subpatch' && inScope(n));
    if (!subs.length) { log('select a sub-patcher to de-encapsulate'); return; }
    const restored = [];
    for (const sub of subs) {
      const all = [...patch.nodes.values()].filter((n) => n.type !== 'log');
      for (const n of childrenOf(sub.id)) measureNode(n);
      const data = { nodes: all.map((n) => ({ id: n.id, type: n.type, parent: parentOf(n), x: n.x, y: n.y, w: n.w, h: n.h, io: n.io })), edges: patch.edges };
      const plan = planDeencapsulate(data, sub.id);
      if (!plan.ok) { log('can’t de-encapsulate: ' + plan.reason); continue; }
      hideInsertNow();
      for (const e of plan.cut) removeEdge(e);
      for (const id of plan.restored) {
        const n = node(id);
        n.parent = plan.parent;
        n.x = plan.moves[id].x; n.y = plan.moves[id].y; n.el.style.left = n.x + 'px'; n.el.style.top = n.y + 'px';
      }
      removeNode(sub);   // takes its inlets and outlets with it
      for (const e of plan.add) addEdge(e.from, e.to);
      if (plan.merged) log(`de-encapsulate: ${plan.merged} cable${plan.merged === 1 ? '' : 's'} came out the same as another and ${plan.merged === 1 ? 'was' : 'were'} laid once`);
      restored.push(...plan.restored);
    }
    applyScopeVisibility();
    growCanvas();
    requestAnimationFrame(redrawAll);
    setSelection(restored);
    recordHistory();
    persist();   // as in encapsulateSelection: the last queued autosave must be this state
    log(`de-encapsulated — ${restored.length} window${restored.length === 1 ? '' : 's'} back on this level`);
  }

  // ---- Log (a fixed bar docked above the sampler) --------------------------
  // A single scrollable #log element lives in a fixed bar pinned above the
  // sampler keyboard. `logShown` toggles its visibility; the dock can also be
  // concertina-collapsed. Both bits are remembered.
  const LOG_COLLAPSE_KEY = 'cdp-web-logdock-collapsed';
  let logEl = null;             // the scrollable text element (#log)
  let logDock = null;           // the docked bar element (lazy)
  let logDockBody = null;       // logEl's home
  let logDockCollapse = null;   // (bool) => set the dock's concertina state
  let logShown = false;

  // Build the docked bar (title + collapse button) and the #log element it
  // hosts, once. Same dbl-click concertina as the sampler.
  function buildLog() {
    if (logDock) return;
    const title = el('span', { class: 'logdock-title', textContent: 'LOG' });
    const collapse = el('button', { class: 'kbd-btn', type: 'button', title: 'Collapse / expand (or double-click the bar)', textContent: '▾' });
    const bar = el('div', { class: 'logdock-bar' }, title, el('span', { class: 'logdock-spacer' }), collapse);
    logDockBody = el('div', { class: 'logdock-body' });
    logEl = el('div', { id: 'log', style: 'white-space:pre-wrap;overflow-wrap:anywhere;font:16px/1.4 var(--ui);overflow:auto' });
    logDockBody.appendChild(logEl);
    logDock = el('div', { class: 'logdock' }, bar, logDockBody);
    document.body.appendChild(logDock);
    logDockCollapse = (c) => {
      logDock.classList.toggle('collapsed', c);
      document.body.classList.toggle('logdock-collapsed', c);
      collapse.textContent = c ? '▸' : '▾';
      try { localStorage.setItem(LOG_COLLAPSE_KEY, c ? '1' : '0'); } catch {}
    };
    const isCollapsed = () => logDock.classList.contains('collapsed');
    collapse.addEventListener('click', (e) => { e.stopPropagation(); logDockCollapse(!isCollapsed()); });
    bar.addEventListener('dblclick', (e) => { if (e.target.closest('button')) return; logDockCollapse(!isCollapsed()); });
    // The collapsed height must equal the bar exactly (else an empty strip shows
    // below it), but the bar grows/shrinks with the chosen UI font — so measure
    // it live rather than guessing. offsetHeight is the bar's border-box; add the
    // dock's own top border to get the dock's collapsed border-box height. Fires
    // on first layout and on every font/theme change; 0 while hidden, so guard it.
    new ResizeObserver(() => {
      const h = bar.offsetHeight;
      if (!h) return;
      const top = parseFloat(getComputedStyle(logDock).borderTopWidth) || 0;
      document.documentElement.style.setProperty('--logdock-bar-h', (h + top) + 'px');
    }).observe(bar);
    setLogSink((line) => { logEl.textContent += (logEl.textContent ? '\n' : '') + line; logEl.scrollTop = 1e9; });
    try { if (localStorage.getItem(LOG_COLLAPSE_KEY) === '1') logDockCollapse(true); } catch {}
  }

  // Reflect logShown into the DOM (dock visibility + desktop fit).
  function renderLog() {
    if (!logDock) return;
    logDock.style.display = logShown ? '' : 'none';
    document.body.classList.toggle('has-logdock', logShown);
  }

  function showLog(on) { buildLog(); logShown = on; renderLog(); }
  const logVisible = () => logShown;

  // ensureLog(show): create on demand, then set visibility (kept for callers).
  function ensureLog(show) { buildLog(); if (show != null) showLog(show); }
  // Log a failure and auto-reveal the log so it can't go unseen; expand the dock
  // if it was concertina'd shut so the message isn't hidden.
  function logError(msg) { log(msg); showLog(true); if (logDockCollapse) logDockCollapse(false); }

  // ---- raw-mode example command (ported from main.js) -----------------------
  const sampleCmd = {};
  for (const e of EFFECTS) {
    if (sampleCmd[e.program]) continue;
    if (!Array.isArray(e.args)) continue; // pipeline effects own their chain; no literal arg template
    const vals = Object.fromEntries((e.params || []).map((p) => [p.name, p.default]));
    // buildArgs isn't imported here; approximate with the catalog args literal swap.
    let a = e.args.map((x) => (x && typeof x === 'object' ? (x.flag ? x.flag + (vals[x.p] ?? '') : String(vals[x.p] ?? '')) : x));
    if (e.domain === 'spectral') a = a.map((x) => (x === '$IN' ? '$ANA' : x === '$IN2' ? '$ANA2' : x === '$OUT' ? '$OUTANA' : x));
    sampleCmd[e.program] = a.join(' ');
  }
  function exampleFor(p) { return sampleCmd[p] || (spectralSet.has(p) ? '$ANA $OUTANA' : '$IN $OUT'); }

  // ---- patch save / load (JSON) ---------------------------------------------
  // The graph topology + each node's settings. Native host state additionally
  // carries compact waveform envelopes, and full WAV bytes where they are small.
  // patchMeta carries a recipe's { name, description, category } so it survives a
  // round-trip (load recipe → save patch); cleared by New patch.
  let patchMeta = null;
  // One node → its plain spec (the saved/clipboard shape). Shared by serialize + copy.
  function serializeNode(n, embedAudio = false) {
    const b = { id: n.id, type: n.type, x: n.x, y: n.y, shaded: n.el.classList.contains('shaded') };
    if (n.name) b.name = n.name;
    if (n.type === 'source') {
      b.source = { kind: n.source.kind, freq: n.source.freq, dur: n.source.dur, url: n.source.url, name: n.source.name };
      // Host-state copy only. A Source is document input, not a disposable preview:
      // retain its full WAV even when large so editor reopen and DAW reload work.
      if (embedAudio) {
        addAudioState(b.source, n.source.wav, { fullWav: true });
        if (!n.source.wav && n.waveCache) b.source.wave = n.waveCache;
      } else if (n.source.wavKey) {
        // Browser: the audio *and* its waveform live in the local store, so the
        // patch carries nothing but the key — which keeps share links small (a
        // stored envelope is ~2.8 KB per Source and barely compresses). The key
        // is machine-local: a shared link or a patch opened elsewhere won't
        // resolve it and lands on an empty-but-named Source, as it always did.
        b.source.audioKey = n.source.wavKey;
      }
    }
    else if (n.type === 'generator') {
      b.gen = { id: n.genId, values: { ...n.state.values }, envs: { ...n.state.envs }, envsOff: parkedEnvs(n.state), data: n.data, analyse: n.getAnalyse?.(), unlocked: n.state.unlocked || undefined, stale: n.stale || undefined };
      if (embedAudio) {
        addAudioState(b.gen, n.wav);
        if (!n.wav && n.waveCache) b.gen.wave = n.waveCache;
      }
    }
    else if (n.type === 'transform') { b.effectId = n.effectId; b.state = { values: { ...n.state.values }, envs: { ...n.state.envs }, envsOff: parkedEnvs(n.state), unlocked: n.state.unlocked || undefined }; }
    else if (isCodeNode(n)) {
      // b.faust / b.csound: the device's language-specific block, same shape.
      const c = b[n.type] = { kind: n.codeKind, code: n.code, values: { ...n.state.values }, envs: { ...n.state.envs }, envsOff: parkedEnvs(n.state), open: Object.keys(n.state.open || {}).length ? { ...n.state.open } : undefined, stale: n.stale || undefined };
      if (embedAudio) {
        addAudioState(c, n.wav);
        if (!n.wav && n.waveCache) c.wave = n.waveCache;
      }
    }
    else if (n.type === 'rawTransform') b.raw = { ...n.raw };
    else if (SPATIAL_TYPES.has(n.type)) {
      b.spatial = { ...n.spatial };
      if (n.state) b.state = { values: { ...n.state.values }, envs: { ...n.state.envs }, envsOff: parkedEnvs(n.state) };
    }
    else if (n.type === 'breakpoint') b.bp = { ...axisFlags(n.bp), text: n.bp.text };
    else if (n.type === 'pick') b.pick = { values: { ...n.state.values } };
    else if (n.type === 'gather') b.gather = { inputs: n.inPorts.length };
    else if (n.type === 'subpatch') {
      // Nested on disk: the sub-patcher carries its own windows and cables.
      const kids = childrenOf(n.id).filter((c) => c.type !== 'log');
      const ids = new Set(kids.map((c) => c.id));
      b.sub = {
        nodes: kids.map((c) => serializeNode(c, embedAudio)),
        edges: patch.edges.filter((e) => ids.has(e.from.node)).map((e) => ({ from: { ...e.from }, to: { ...e.to } })),
      };
    }
    else if (n.type === 'inlet' || n.type === 'outlet') b.io = { ...n.io };
    else if (n.type === 'output') {
      b.output = { stale: n.stale || undefined };
      if (embedAudio) {
        addAudioState(b.output, n.result);
        if (!n.result && n.waveCache) b.output.wave = n.waveCache;
      }
    }
    return b;
  }
  // Envelopes switched off with ∿ are parked in state.envsOff so the curve comes
  // back when the envelope is switched on again (see paramRow). They travel with
  // the patch, but only when there are any — most nodes have none.
  function parkedEnvs(state) {
    const off = state?.envsOff;
    return off && Object.keys(off).length ? { ...off } : undefined;
  }
  function serialize({ embedAudio = false } = {}) {
    // The main patch's windows and cables; sub-patchers carry their own (serializeNode).
    const nodes = [...patch.nodes.values()].filter((n) => n.type !== 'log' && parentOf(n) == null).map((n) => serializeNode(n, embedAudio));
    const edges = patch.edges.filter((e) => edgeScope(e) == null).map((e) => ({ from: { ...e.from }, to: { ...e.to } }));
    const out = { app: 'cdp-web-patch', v: 1, tempo: getBpm(), nodes, edges };
    if (!isDefaultPvoc()) out.pvoc = getPvoc();   // only stored when changed; absent = CDP's 1024 / 3
    if (keyboardVisible()) out.sampler = true;   // only stored when shown; absent = hidden
    if (patchMeta) out.metadata = patchMeta;
    return out;
  }
  // .cdp is our patch extension (JSON inside); .cdpweb.json is the legacy name
  // and still opens via Open patch… / drag-drop.
  const patchFileName = () => ((patchMeta?.name || 'patch').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'patch') + '.cdp';
  // Real save-to-location (File System Access API, Chrome/Edge): the picked
  // handle is kept so Save overwrites the same file in place, desktop-style.
  // Cleared whenever a different patch becomes the document (New / Open /
  // recipe / share link — see loadPatch's resetSample and newPatch). Other
  // browsers fall back to a plain download into the Downloads folder.
  let patchHandle = null;
  const clearPatchHandle = () => { patchHandle = null; };
  const canPickFiles = () => typeof window.showSaveFilePicker === 'function' && !inNativeHost();
  const PATCH_PICKER_TYPES = [{ description: 'CDP patch', accept: { 'application/json': ['.cdp'] } }];
  // The picked file name becomes the patch name, so the two never diverge.
  const setNameFromFile = (fname) => { patchMeta = { ...(patchMeta || {}), name: fname.replace(/\.(cdpweb\.json|cdp|json)$/i, '') }; };
  async function savePatch({ pickNew = false } = {}) {
    const json = JSON.stringify(serialize(), null, 1);
    if (canPickFiles()) {
      try {
        if (pickNew || !patchHandle) {
          patchHandle = await window.showSaveFilePicker({ suggestedName: patchFileName(), types: PATCH_PICKER_TYPES });
          setNameFromFile(patchHandle.name);
          persist();
        }
        const w = await patchHandle.createWritable();
        await w.write(json); await w.close();
        log(`saved ${patchHandle.name} — ${patch.edges.length} cables`);
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return;   // user cancelled the picker
        logError('save failed: ' + e.message);  // e.g. permission lost — fall back to a download
        clearPatchHandle();
      }
    }
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = el('a', { href: url, download: patchFileName() }); a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    log(`saved ${patchFileName()} — ${patch.edges.length} cables`);
  }
  // Save as…: with a save picker the OS dialog names the patch; without one,
  // prompt for a name first (it lives in metadata, the same slot recipes use,
  // so it travels with the file, the session, and share links).
  async function savePatchAs() {
    if (canPickFiles()) return savePatch({ pickNew: true });
    const name = await gemPrompt('Patch name<br><span class="muted">kept with the patch and used as the file name</span>',
      patchMeta?.name || '', { ok: 'Save', placeholder: 'my patch' });
    if (!name) return;
    patchMeta = { ...(patchMeta || {}), name };
    persist();
    savePatch();
  }
  // Encode the whole patch into a shareable link (#patch=…, see share.js) and put
  // it up as a QR code — the shortest path from this screen to the phone next to
  // it. What does and doesn't travel is folded behind the dialog's ?; the one
  // caveat that depends on *this* patch stays in plain sight, since disk-picked
  // audio can't travel in a URL and those Sources will arrive empty.
  async function shareLink() {
    if (!shareSupported()) { await gemAlert('This browser can’t build share links (it lacks CompressionStream).'); return; }
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    // The link for a given patch name, built once and kept. The name lives inside
    // the compressed payload, so each one is a fresh encode — but the dialog warms
    // the cache as you type, so pressing Copy / Share hands over a link that is
    // already built. That matters: both the clipboard and navigator.share want to
    // be called from the press itself, and an await on the compression can spend
    // the user activation they check for (Safari especially).
    const links = new Map();
    const linkFor = async (name) => {
      if (!links.has(name)) {
        const payload = serialize();
        const meta = { ...(patchMeta || {}), name: name || undefined };
        if (Object.values(meta).some((v) => v !== undefined)) payload.metadata = meta; else delete payload.metadata;
        links.set(name, location.origin + location.pathname + location.search + '#patch=' + await encodeShare(payload));
      }
      return links.get(name);
    };
    const initial = patchMeta?.name || '';
    const url0 = await linkFor(initial);
    const fileSrcs = [...patch.nodes.values()].filter((n) => n.type === 'source' && n.source.kind === 'file' && n.source.wav);
    let msg = 'Scan to open this patch on another device.';
    if (fileSrcs.length) {
      const names = fileSrcs.map((n) => `<b>${esc(n.source.name || n.id)}</b>`).join(', ');
      msg += `<br><br>In this patch, ${names} came from disk — `
        + `${fileSrcs.length === 1 ? 'that Source will open' : 'those Sources will open'} empty.`;
    }
    const nameLabel = 'Patch name:';
    const details ='A share link carries the <b>whole patch</b> — every window, cable and setting — packed into the link itself. '
      + 'Nothing is uploaded: the link <b>is</b> the patch.<br><br>'
      + 'Audio is the exception. A Source loaded from disk opens <b>empty</b> for whoever follows the link; '
      + 'one loaded with the <b>URL…</b> button stores its address and arrives with its sound.<br><br>'
      + 'A long patch makes a dense code — if a camera struggles with it, copy the link instead.';
    // The code is of the link, so it is rebuilt whenever the name changes it. A
    // token guards against a slow encode landing after a later keystroke's.
    const qr = qrPanel('This patch is too big for a QR code — copy the link instead.');
    qr.show(url0);
    let latest = initial;
    // The platform share sheet (phones, and macOS Safari) beats the clipboard for
    // getting a link into a message; where there's no sheet, Copy is the whole flow.
    const canSheet = typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare({ url: url0 }));
    const sheetTitle = (name) => (name ? `${name} — cdp-web` : 'cdp-web patch');
    let sheet = null, copied = null, warm = 0;
    const { choice, value: name } = await gemPrompt(msg, initial, {
      icon: '↗',
      placeholder: 'untitled patch',
      content: qr.node,
      label: nameLabel,
      details,
      // On a phone this dialog is mostly there to be read and pressed; focusing
      // the name field first would put the keyboard over it.
      autofocus: !matchMedia('(pointer: coarse)').matches,
      onInput: (n) => {
        latest = n;
        clearTimeout(warm);
        warm = setTimeout(() => {
          linkFor(n).then((u) => { if (latest === n) qr.show(u); }).catch(() => { /* pressing will retry */ });
        }, 250);
      },
      buttons: [
        { label: 'Cancel', value: 'cancel' },
        { label: 'Copy link', value: 'copy', primary: !canSheet, press: (n) => { const u = links.get(n); if (u) copied = navigator.clipboard?.writeText(u); } },
        ...(canSheet ? [{ label: 'Share…', value: 'sheet', primary: true, press: (n) => { const u = links.get(n); if (u) sheet = navigator.share({ title: sheetTitle(n), url: u }); } }] : []),
      ],
    });
    clearTimeout(warm);
    if (choice !== 'copy' && choice !== 'sheet') return;
    // What was sent is the patch's name, so this copy takes it too — Save patch
    // and the file name follow it from here.
    if ((patchMeta?.name || '') !== name && (name || patchMeta)) {
      patchMeta = { ...(patchMeta || {}), name: name || undefined };
      persist();
    }
    const url = await linkFor(name);   // resolved already unless they typed and pressed within the warm-up
    if (choice === 'sheet') {
      try {
        await (sheet || navigator.share({ title: sheetTitle(name), url }));
        log(`shared patch link — ${url.length} chars`);
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return;             // the sheet was dismissed
        log('share sheet unavailable — copying instead');   // fall through to the clipboard
      }
    }
    try { await (copied || navigator.clipboard.writeText(url)); log(`share link copied — ${url.length} chars`); }
    catch { await gemPrompt('Copy the share link:', url, { ok: 'Done' }); }
  }
  // Open a patch out of a share-link payload that arrived by hand (pasted link or
  // clipboard) rather than in this page's own address. Always asks first: unlike
  // the boot-time path, there is always a desk here for it to replace.
  async function openSharePayload(payload) {
    let data;
    try { data = await decodeShare(payload); }
    catch (e) { logError('could not read that share link: ' + e.message); return false; }
    if (!data || data.app !== 'cdp-web-patch' || !Array.isArray(data.nodes)) { logError('that link isn’t a cdp-web patch'); return false; }
    const name = data.metadata?.name;
    const choice = await gemAlert(
      `Open the shared patch${name ? ` <b>${name.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</b>` : ''} from this link?<br>It replaces the patch on your desk.`,
      [{ label: 'Cancel', value: 'cancel' }, { label: 'Open', value: 'open', primary: true }],
    );
    if (choice !== 'open') return false;
    if (Number(data.v) > 1) log('this shared patch is from a newer cdp-web — loading what it can.');
    loadPatch(data, { resetSample: true });
    persist();
    log('loaded shared patch from link.');
    return true;
  }
  // A share link reaching an app that is *already running*, rather than one
  // booting at that address. Two ways in: the OS handing a captured link to an
  // installed PWA (launchQueue's targetURL — with `focus-existing` the window is
  // focused and never navigated, so nothing else would notice), and the address
  // gaining a #patch= without a reload (a link pasted into the address bar of a
  // tab already here). Boot handles the address it started with; this handles
  // every arrival after that, and the payload guard keeps a link delivered twice
  // — captured *and* navigated — from asking twice.
  let lastShareParam = null;
  async function openShareFromUrl(text) {
    if (isEmbedded() || inPlugin() || inNativeHost()) return;
    const payload = shareParamFromText(text);
    if (!payload || payload === lastShareParam) return;
    lastShareParam = payload;
    await openSharePayload(payload);
    // Whether or not it was opened: the address shouldn't imply a link is still
    // pending. replaceState, so this can't loop back through hashchange.
    stripShareParam();
  }
  // File ▸ Open shared link… — paste a link in rather than following it. This is
  // the only way into an app added to an iOS home screen: iOS opens links in the
  // browser and won't hand them to an installed web app (Android's WebAPK does,
  // so there a link opens the app directly).
  async function openSharedLink() {
    if (!shareSupported()) { await gemAlert('This browser can’t read share links (it lacks DecompressionStream).'); return; }
    const text = await gemPrompt(
      'Paste a <b>share link</b> to open the patch it carries.'
      + '<br><span class="muted">Long-press the link wherever you received it, choose Copy, then paste it here.</span>',
      '', { ok: 'Open', placeholder: 'https://…#patch=…' },
    );
    if (!text) return;
    const payload = shareParamFromText(text);
    if (!payload) { logError('that doesn’t look like a share link — no patch= in it'); return; }
    await openSharePayload(payload);
  }
  function spawnFromSpec(s) {
    switch (s.type) {
      case 'source': return spawnSource(s.source);
      case 'generator': return genById[s.gen?.id] ? spawnGenerator(s.gen.id, { ...s.gen, values: s.gen.values || {}, envs: s.gen.envs || {} }) : null;
      case 'transform': return byId[s.effectId] ? spawnTransform(s.effectId, s.state) : null;
      case 'faust': return spawnFaust(s.faust?.kind || 'effect', { ...s.faust, values: s.faust?.values || {}, envs: s.faust?.envs || {} });
      case 'csound': return spawnCsound(s.csound?.kind || 'effect', { ...s.csound, values: s.csound?.values || {}, envs: s.csound?.envs || {} });
      // legacy prototype node types (pre-unified Faust device)
      case 'faustGenerator': return spawnFaust('generator', { code: s.faust?.code, values: s.faust?.values || {}, envs: s.faust?.envs || {} });
      case 'faustEffect': return spawnFaust('effect', { code: s.faust?.code, values: s.faust?.values || {}, envs: s.faust?.envs || {} });
      case 'rawTransform': return spawnRaw(s.raw);
      case 'spatialBinauralPanner': return spawnSpatialBinauralPanner({ ...(s.spatial || {}), state: s.state });
      case 'spatialVbap': return spawnSpatialVbap({ ...(s.spatial || {}), state: s.state });
      case 'spatialHoaEncode': return spawnSpatialHoaEncode({ ...(s.spatial || {}), state: s.state });
      case 'spatialHoaRotate': return spawnSpatialHoaRotate({ ...(s.spatial || {}), state: s.state });
      case 'spatialHoaBinaural': return spawnSpatialHoaBinaural(s.spatial);
      case 'spatialHoaDecode': return spawnSpatialHoaDecode(s.spatial);
      case 'spatialRoom': return spawnSpatialRoom({ ...(s.spatial || {}), state: s.state });
      case 'spatialConvolver': return spawnSpatialConvolver(s.spatial);
      case 'breakpoint': return spawnBreakpoint(s.bp);
      case 'pvocAnalyse': return spawnPvoc('anal');
      case 'pvocResynth': return spawnPvoc('synth');
      case 'pick': return spawnPick(s.pick);
      case 'gather': return spawnGather(s.gather);
      case 'output': return spawnOutput(s.output);
      case 'subpatch': return spawnSubpatch(s);
      case 'inlet': return spawnIo('inlet', s.io);
      case 'outlet': return spawnIo('outlet', s.io);
      default: return null;
    }
  }
  // Spawn serialized windows (onto the current level, or spawnInto's) and place
  // each where place(spec) says. Returns the old-id → new-id map, for wireEdges.
  // Shared by loadPatch, pasteFragment and spawnSubpatch.
  function spawnSpecs(specs, place) {
    const idMap = new Map(), made = [];
    for (const s of specs) {
      const n = spawnFromSpec(s);
      if (!n) { log('skipped node ' + s.type + (s.effectId ? ' (' + s.effectId + ')' : '')); continue; }
      if (s.name) { n.name = s.name; applyTitle(n); }
      const { x, y } = place(s);
      n.x = x; n.y = y; n.el.style.left = x + 'px'; n.el.style.top = y + 'px';
      if (s.shaded) { n.el.classList.add('shaded'); const sh = n.el.querySelector('.gwin-shade'); if (sh) sh.textContent = '▸'; }
      idMap.set(s.id, n.id); made.push(n);
    }
    return { idMap, made };
  }
  // A Faust / Csound device's sockets beyond its first input (in2…, param:…)
  // only exist once its code has compiled, which is async. A cable into one of
  // those waits for the compile instead of being dropped; its promise goes on
  // deferredWires, which the caller drains to know when the document is whole.
  let deferredWires = [];
  function wireEdges(edges, idMap) {
    for (const e of edges || []) {
      const from = { node: idMap.get(e.from.node), port: e.from.port };
      const to = { node: idMap.get(e.to.node), port: e.to.port };
      if (!from.node || !to.node) continue;
      const t = node(to.node);
      if (t?.codeReady && !portKind(t, to.port)) {
        deferredWires.push(t.codeReady.then(() => { if (node(from.node) && node(to.node)) addEdge(from, to); }));
        continue;
      }
      addEdge(from, to);
    }
  }
  // resetSample: drop the loaded sampler sample (for loading a *different* patch —
  // Open / recipe); left false for undo/redo and boot restore so those don't
  // needlessly silence the keyboard.
  function loadPatch(data, options = {}) {
    if (!data || data.app !== 'cdp-web-patch' || !Array.isArray(data.nodes)) { logError('not a CDP patch file'); return; }
    const { arrange, fit } = resolvePatchView(data, options);
    const { resetSample = false } = options;
    const loadSerial = ++patchLoadSerial;
    applyingPatch = true;
    patchMeta = data.metadata || null;
    if (typeof data.tempo === 'number') setBpm(data.tempo);
    // The spectral settings belong to the patch: one without the field was made
    // at the defaults and must keep rendering at them. A value pvoc would reject
    // (a hand-edited file) falls back to the defaults rather than failing the load.
    try { setPvoc(data.pvoc); } catch (e) { setPvoc(null); logError(`ignored this patch's spectral settings — ${e.message}`); }
    for (const n of [...patch.nodes.values()]) if (n.type !== 'log') removeNode(n);
    resetScope();   // the new document opens on its main patch
    if (resetSample) { lastResult = null; lastResultStale = false; lastResultLabel = ''; if (sampler) sampler.clearSample(); clearPatchHandle(); }   // resetSample ⇒ a different document, so Save must re-pick its file
    setKeyboardVisible(!!data.sampler);   // sampler dock travels with the patch (hidden unless stored)
    clearSelection();   // ids are re-minted below, so any current selection is stale
    cascade = 0;
    const { idMap } = spawnSpecs(data.nodes, (s) => ({ x: s.x, y: s.y }));
    // ports need a layout pass before cables can be drawn to them
    requestAnimationFrame(() => {
      wireEdges(data.edges, idMap);
      const waits = deferredWires.splice(0);   // cables (here or inside sub-patchers) waiting on a compile
      // Windows now have real sizes; auto-arrange when asked (e.g. recipes, whose
      // saved positions don't account for the inserted PVOC nodes / window widths).
      if (arrange) applyAutoLayout({ scroll: !fit }); else growCanvas();
      // Arrange uses the windows' measured dimensions. Fit on the following
      // frame so it measures the finished layout rather than the imported x/y.
      if (fit) requestAnimationFrame(zoomToFit);
      redrawAll();
      if (options.scopePath?.length) enterIndexPath(options.scopePath);   // undo / redo stay on the level they were on
      log(`loaded patch — ${idMap.size} windows, ${(data.edges || []).length} cables`);
      // The transaction ends once every cable is down, so the history baseline
      // and the published graph are the whole document.
      const finish = () => {
        if (loadSerial !== patchLoadSerial) return;   // a newer load took over
        recordHistory();   // seed/refresh the undo baseline (deduped for undo/redo)
        applyingPatch = false;
        persist();        // publish one complete graph after the restore transaction
      };
      if (waits.length) Promise.all(waits).then(finish); else finish();
    });
  }
  // ---- copy / paste a sub-graph --------------------------------------------
  // Copy the selected nodes + the edges fully inside the selection (boundary
  // edges are dropped). Stored in-memory and mirrored to the system clipboard.
  function copySelection() {
    const ids = new Set(effectiveSelection().filter((id) => node(id) && node(id).type !== 'log'));
    if (!ids.size) return;
    const nodes = [...ids].map((id) => serializeNode(node(id)));
    const edges = patch.edges.filter((e) => ids.has(e.from.node) && ids.has(e.to.node)).map((e) => ({ from: { ...e.from }, to: { ...e.to } }));
    clipboard = { app: 'cdp-web-patch', v: 1, kind: 'clip', nodes, edges };
    pasteCascade = 0;
    try { navigator.clipboard?.writeText(JSON.stringify(clipboard)).catch(() => {}); } catch { /* no clipboard API */ }
    log(`copied ${nodes.length} window${nodes.length === 1 ? '' : 's'}`);
  }
  // Paste the clipboard sub-graph (preferring the system clipboard so it survives
  // reload / other tabs, falling back to the in-memory copy). Additive: spawns
  // fresh ids, offsets position, re-wires internal edges, selects the new copy.
  async function paste(anchor = null) {
    let frag = clipboard, link = null;
    try {
      const txt = await navigator.clipboard?.readText();
      if (txt) {
        // A share link on the clipboard is a whole patch, not a fragment to add
        // to this one — so pasting one opens it (after asking) instead.
        link = shareParamFromText(txt);
        if (!link) { const o = JSON.parse(txt); if (o && o.app === 'cdp-web-patch' && Array.isArray(o.nodes)) frag = o; }
      }
    } catch { /* permission denied / not JSON — use in-memory clipboard */ }
    if (link) { await openSharePayload(link); return; }
    pasteFragment(frag, anchor);
  }
  // Duplicate the working set: serialize the selected nodes + their internal
  // edges and drop a cascaded copy, without touching the clipboard.
  function duplicateSelection() {
    const ids = new Set(effectiveSelection().filter((id) => node(id) && node(id).type !== 'log'));
    if (!ids.size) return;
    const nodes = [...ids].map((id) => serializeNode(node(id), true));
    const edges = patch.edges.filter((e) => ids.has(e.from.node) && ids.has(e.to.node)).map((e) => ({ from: { ...e.from }, to: { ...e.to } }));
    pasteFragment({ nodes, edges });
  }
  // Spawn a serialized sub-graph and select the fresh copy. Shared by Paste and
  // Duplicate. With no `anchor`, cascades down-right so it doesn't land exactly on
  // the original; with an `anchor` (canvas-unit point) drops the cluster's
  // top-left there — used by "Paste here" from the canvas menu.
  function pasteFragment(frag, anchor = null) {
    if (!frag || !frag.nodes?.length) return;
    let dx, dy;
    if (anchor) {
      const minX = Math.min(...frag.nodes.map((s) => s.x || 0)), minY = Math.min(...frag.nodes.map((s) => s.y || 0));
      dx = anchor.x - minX; dy = anchor.y - minY; pasteCascade = 0;
    } else {
      const off = 28 * (++pasteCascade); dx = off; dy = off;
    }
    const { idMap, made } = spawnSpecs(frag.nodes, (s) => ({ x: Math.max(0, (s.x || 0) + dx), y: Math.max(0, (s.y || 0) + dy) }));
    const newIds = made.map((n) => n.id);
    if (viewScope != null) syncSubPorts(node(viewScope));   // pasted inlets / outlets are ports now, in their places
    requestAnimationFrame(() => {                  // ports need a layout pass before cables draw
      wireEdges(frag.edges, idMap);
      growCanvas(); redrawAll(); setSelection(newIds);
      log(`pasted ${newIds.length} window${newIds.length === 1 ? '' : 's'}`);
      // one deterministic undo entry, once any cable waiting on a compile is down
      Promise.all(deferredWires.splice(0)).then(() => recordHistory());
    });
  }
  async function openPatch() {
    // With the File System Access API, keep the opened file's handle so a later
    // Save overwrites it in place rather than prompting or downloading.
    if (canPickFiles() && typeof window.showOpenFilePicker === 'function') {
      try {
        const [h] = await window.showOpenFilePicker({ types: [{ description: 'CDP patch', accept: { 'application/json': ['.cdp', '.json'] } }] });
        loadPatch(JSON.parse(await (await h.getFile()).text()), { resetSample: true });
        patchHandle = h;   // after loadPatch, which clears the previous handle
      } catch (err) { if (err?.name !== 'AbortError') logError('load failed: ' + err.message); }
      return;
    }
    const inp = el('input', { type: 'file', accept: '.cdp,.json,application/json', style: 'display:none' });
    inp.onchange = async (e) => { const f = e.target.files[0]; if (!f) return; try { loadPatch(JSON.parse(await f.text()), { resetSample: true }); } catch (err) { logError('load failed: ' + err.message); } };
    document.body.appendChild(inp); inp.click(); setTimeout(() => inp.remove(), 1000);
  }

  // ---- recipes (ready-made example patches) ---------------------------------
  // Each recipe is a self-contained cdp-web-patch (a synth generator feeds the
  // chain), so it renders immediately. Deep-clone so loadPatch can't mutate the
  // shared RECIPES data. See recipes.js.
  function loadRecipe(recipe) {
    loadPatch(JSON.parse(JSON.stringify(recipe)), { arrange: true, resetSample: true });
    log(`recipe: ${recipe.metadata?.name || 'untitled'} — press ▶ on the Output to render`);
  }
  function recipeMenu() {
    const items = []; let cat = null;
    for (const r of RECIPES) {
      const c = r.metadata?.category || '';
      if (c !== cat) { if (items.length) items.push({ sep: true }); cat = c; }
      items.push({ label: r.metadata?.name || 'Recipe', action: () => loadRecipe(r) });
    }
    return items;
  }

  // ---- auto-persist to localStorage + undo/redo history ---------------------
  // Native plugin state is shadowed immediately: a DAW may request state or close
  // the editor at any time, so correctness cannot depend on a delayed JS timer.
  // Only localStorage and undo history remain debounced so a knob sweep coalesces.
  let saveTimer = null;
  function persist() {
    if (applyingPatch) return;
    const data = serialize();
    if (inPlugin()) {
      // This is the authoritative snapshot saveCustomState() reads. Every audio
      // preview contributes a bounded envelope; small WAVs are included too.
      try { IPlugSendMsg({ msg: 'SPXFUI', data: JSON.stringify(serialize({ embedAudio: true })) }); } catch { /* bridge unavailable */ }
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!inPlugin()) {
        try { localStorage.setItem(STORE_KEY, JSON.stringify(data)); } catch { /* storage full / disabled */ }
      }
      recordHistory(data);
    }, 400);
  }
  // An id-independent fingerprint: loadPatch re-mints node ids, so compare logical
  // structure (ids stripped, edges keyed by node order) — otherwise every restore
  // would look like a new state and undo/redo would never converge.
  // Sub-patchers nest their own nodes and edges, so this recurses.
  function histLevel(nodes, edges) {
    const order = new Map(nodes.map((n, i) => [n.id, i]));
    return {
      nodes: nodes.map(({ id, ...rest }) => (rest.sub ? { ...rest, sub: histLevel(rest.sub.nodes || [], rest.sub.edges || []) } : rest)),
      edges: (edges || []).map((e) => ({ f: [order.get(e.from.node), e.from.port], t: [order.get(e.to.node), e.to.port] })),
    };
  }
  function histKey(data) {
    return JSON.stringify({ tempo: data.tempo, pvoc: data.pvoc, ...histLevel(data.nodes, data.edges) });
  }
  // Push a snapshot unless it's logically identical to the current one (so an
  // undo/redo's own loadPatch never creates a spurious entry, preserving redo).
  function recordHistory(data = serialize()) {
    const key = histKey(data);
    if (history[histIndex] && history[histIndex].key === key) return;
    history = history.slice(0, histIndex + 1);
    history.push({ snap: JSON.stringify(data), key });
    if (history.length > 80) history.shift();
    histIndex = history.length - 1;
  }
  const canUndo = () => histIndex > 0;
  const canRedo = () => histIndex < history.length - 1;
  function undo() { if (!canUndo()) return; const scopePath = scopeIndexPath(); histIndex--; loadPatch(JSON.parse(history[histIndex].snap), { scopePath }); log('undo'); }
  function redo() { if (!canRedo()) return; const scopePath = scopeIndexPath(); histIndex++; loadPatch(JSON.parse(history[histIndex].snap), { scopePath }); log('redo'); }
  function readSaved() {
    // Plugin mode: the host restores the graph by pushing it via CDPLoadGraph (see
    // the graph handler at boot), so never restore from shared localStorage here.
    if (inPlugin()) return null;
    try { const d = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); return d && d.app === 'cdp-web-patch' && d.nodes?.length ? d : null; }
    catch { return null; }
  }
  function newPatch() {
    patchMeta = null;
    setPvoc(null);   // a fresh patch analyses at the defaults
    clearPatchHandle();
    for (const n of [...patch.nodes.values()]) if (n.type !== 'log') removeNode(n);
    resetScope();
    cascade = 0;
    // Drop the previous patch's rendered result so the sampler doesn't keep
    // replaying it (it's re-pushed whenever the keyboard is shown).
    lastResult = null; lastResultStale = false; lastResultLabel = '';
    if (sampler) sampler.clearSample();
    setKeyboardVisible(false);   // a fresh patch starts with the sampler hidden
    const s = spawnSource(); s.x = 30; s.y = 20; s.el.style.left = '30px'; s.el.style.top = '20px';
    const o = spawnOutput(); o.x = 560; o.y = 20; o.el.style.left = '560px'; o.el.style.top = '20px';
    persist(); recordHistory();
  }
  // Save the last rendered result, warning first if the graph changed since it ran.
  async function saveResult() {
    if (!lastResult) return;
    if (lastResultStale) {
      const choice = await gemAlert(
        'The rendered output is <b>out of date</b>.<br>The graph has changed since it was last run, so this file won’t reflect your latest edits.<br><br>Re-run an Output window for a current result.',
        [{ label: 'Cancel', value: 'cancel' }, { label: 'Save anyway', value: 'save', primary: true }],
      );
      if (choice !== 'save') return;
    }
    saveWav(lastResult, wavFileName(lastResultLabel));
  }

  // File ▸ New recording: record from an audio input into a new Source. The
  // take lands like a dropped file — stored, undoable, at the next cascade spot.
  function newRecording() {
    return openRecorderDialog({
      sampleRate: sessionRate,
      makeTransport,
      onError: (e) => logError('recording failed: ' + e.message),
      onCreate: (wav, name) => {
        const src = spawnSource();
        src.setWav(wav, name);
        revealNode(src);
        recordHistory();
        log(`recorded "${name}" (${wavDuration(wav).toFixed(2)}s)`);
      },
    });
  }

  // ---- menu bar -------------------------------------------------------------
  // Save patch / Save result both write a file, so they are omitted in a host
  // WebView that can't (see canSaveFile) — Open patch still works, its file input
  // is native. The trailing separator goes with them.
  dropdown($('m-file'), () => [
    { label: 'New patch', action: () => newPatch() },
    { sep: true },
    { label: 'Add audio file source', action: () => spawnSource() },
    // Only where the page may open a microphone (a secure context with
    // getUserMedia) — a host WebView without one simply doesn't list it.
    ...(recordingSupported() ? [{ label: 'New recording…', action: () => newRecording() }] : []),
    { label: 'Add audio file output', action: () => spawnOutput() },
    // The low-level escape hatch sits with the other "add a window" commands
    // rather than in Process, which is the effect catalogue proper.
    { label: 'Add raw CDP process', action: () => spawnRaw() },
    { sep: true },
    { label: 'Open patch…', action: () => openPatch() },
    // Kept even in a native host: a link can't be *made* there, but one that
    // arrives from elsewhere still opens.
    ...(shareSupported() ? [{ label: 'Open shared link…', action: () => openSharedLink() }] : []),
    ...(canSaveFile() ? [
      { label: 'Save patch…', action: () => (patchMeta?.name ? savePatch() : savePatchAs()) },
      { label: 'Save patch as…', action: () => savePatchAs() },
    ] : []),
    // Share links carry the app's own URL, so they're meaningless inside a
    // native host WebView (local origin) — browser only.
    ...(!inNativeHost() ? [{ label: 'Share patch…', action: () => shareLink() }] : []),
    { sep: true },
    { label: 'Recipes', submenu: () => recipeMenu() },
    ...(canSaveFile()
      ? [{ sep: true }, { label: 'Save result…', disabled: !lastResult, action: () => saveResult() }]
      : []),
  ]);
  if ($('m-edit')) dropdown($('m-edit'), () => [
    { label: 'Undo', disabled: !canUndo(), action: () => undo() },
    { label: 'Redo', disabled: !canRedo(), action: () => redo() },
    { sep: true },
    { label: 'Select all', action: () => setSelection(scopeNodes().filter((n) => n.type !== 'log').map((n) => n.id)) },
    { label: 'Copy', disabled: !effectiveSelection().length, action: () => copySelection() },
    { label: 'Cut', disabled: !effectiveSelection().length, action: () => { copySelection(); deleteSelection(); } },
    { label: 'Paste', disabled: !clipboard, action: () => paste() },
    { label: 'Delete', disabled: !effectiveSelection().length, action: () => deleteSelection() },
    { sep: true },
    { label: `Encapsulate  (${modKey}G)`, disabled: !effectiveSelection().length, action: () => encapsulateSelection() },
    { label: `De-encapsulate  (${modKey}⇧G)`, disabled: !effectiveSelection().some((id) => node(id)?.type === 'subpatch'), action: () => deencapsulateSelection() },
    { sep: true },
    { label: 'Arrange nodes', action: () => applyAutoLayout() },
  ]);
  // Cmd/Ctrl+Z = undo, +Shift = redo (Ctrl+Y too) — but let text fields undo their own.
  addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey)) return;
    const k = e.key.toLowerCase();
    const ae = document.activeElement;
    const tag = (ae?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea') return;
    if (k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (k === 'y') { e.preventDefault(); redo(); }
    else if (k === 'l') { e.preventDefault(); applyAutoLayout(); }
    else if (k === 'g') { e.preventDefault(); e.shiftKey ? deencapsulateSelection() : encapsulateSelection(); }   // overrides the browser's Find next
    else if (k === '=' || k === '+') { e.preventDefault(); zoomBy(1.2); }   // ⌘/Ctrl +  → zoom in
    else if (k === '-' || k === '_') { e.preventDefault(); zoomBy(1 / 1.2); }   // ⌘/Ctrl −  → zoom out
    else if (k === '0') { e.preventDefault(); setZoom(1); }                  // ⌘/Ctrl 0  → reset
    else if (k === 'c' || k === 'v' || k === 'x' || k === 'a') {
      if (ae?.isContentEditable || ae?.closest?.('[popover]')) return;   // let text fields / dialogs keep native behaviour
      e.preventDefault();
      if (k === 'c') copySelection();
      else if (k === 'v') paste();
      else if (k === 'x') { copySelection(); deleteSelection(); }
      else setSelection(scopeNodes().filter((n) => n.type !== 'log').map((n) => n.id));
    }
  });
  // The Output to act on for the spacebar transport: the focused Output if one is
  // focused, else the primary ('out'), else the first one in the patch.
  function activeOutput() {
    const f = focusedId && node(focusedId);
    if (f && f.type === 'output') return f;
    return node('out') || [...patch.nodes.values()].find((x) => x.type === 'output') || null;
  }
  // The transport action, shared by the spacebar and the bottom bar's ▶ button.
  // Playing → stop. Otherwise play the Output; if it's out of date (changed since
  // the last Run, or never run) Run it first, then play.
  let transportBusy = false;   // a Run kicked off by the transport is in flight
  async function toggleTransport() {
    // A full-screen editor (waveform navigator or envelope editor) covers the
    // desktop but not the transport bar, so while one is up the bar drives what's
    // on screen — its own audio — not the patch's Output. Same rule the spacebar
    // follows by yielding to the editor.
    const view = activeView();
    if (view) { view.togglePlay(); return; }
    if (player.isPlaying()) { player.stop(); return; }
    if (transportBusy) return;
    const o = activeOutput();
    if (!o) { log('nothing to play — this patch has no Output window'); return; }
    if (o.upToDate()) { o.play(); return; }
    transportBusy = true; syncTransportBar();
    try { const wav = await o.run(); if (wav) o.play(); }
    finally { transportBusy = false; syncTransportBar(); }
  }
  // The bottom bar: the same action in a fixed, thumb-reachable place, for when
  // the Output window is scrolled off-screen (or buried) on a small display.
  const tbarPlay = $('tbarPlay');
  // Rendering can take seconds, so the bar shows it rather than looking dead —
  // the node's own Run button says "Running…" for the same reason.
  function syncTransportBar() {
    if (!tbarPlay) return;
    tbarPlay.classList.toggle('playing', player.isPlaying());
    tbarPlay.disabled = transportBusy;
  }
  if (tbarPlay) {
    tbarPlay.addEventListener('click', () => { document.activeElement?.blur?.(); toggleTransport(); });
    player.on(syncTransportBar);   // follows the shared player, as a node's transport does
  }
  // The local audio store is invisible while it works, and it only ever grows: a
  // long session of dropped files and dragged-out renders can quietly park a few
  // hundred MB on the machine. Past this much, the bottom bar says so and offers
  // the way to deal with it. Well under the store's own 512 MB cap — a note, not
  // an alarm — and browser-only, since a native host keeps source audio itself.
  const STORE_NOTE_BYTES = 100 * 1024 * 1024;
  const tbarNote = $('tbarNote');
  const fmtStoreSize = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : `${Math.round(b / 1048576)} MB`);
  async function refreshStoreNote() {
    if (!tbarNote || inNativeHost()) return;
    let bytes = 0;
    try { ({ bytes } = await storeUsage()); } catch { return; }   // store unavailable: nothing to report
    tbarNote.hidden = bytes < STORE_NOTE_BYTES;
    if (tbarNote.hidden) return;
    const size = fmtStoreSize(bytes);
    tbarNote.textContent = `⛁ ${size} cached`;
    tbarNote.title = `This browser is holding ${size} of Source audio — click to review or clear it`;
  }
  tbarNote?.addEventListener('click', () => { document.activeElement?.blur?.(); storedAudioDialog(); });
  // Off the boot path: the first look costs a pass over the store's metadata, and
  // nothing about it is urgent.
  setTimeout(() => { refreshStoreNote(); }, 2000);
  addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.metaKey || e.ctrlKey || e.altKey) return;
    const ae = document.activeElement;
    const tag = (ae?.tagName || '').toLowerCase();
    const type = (ae?.type || '').toLowerCase();
    // Text-entry controls keep the spacebar for typing. A focused slider (or other
    // non-text control) shouldn't swallow it — yield to the transport instead.
    const typing = (tag === 'input' && type !== 'range') || tag === 'textarea' || tag === 'select' || ae?.isContentEditable;
    if (typing) return;
    if (ae?.closest?.('[popover]')) return;        // a dropdown / dialog is open
    if (document.querySelector('.wfx, .bpx')) return;   // a full-screen editor handles its own space
    e.preventDefault();
    if (e.repeat) return;                            // ignore auto-repeat while held
    ae?.blur?.();                                    // return focus to the desktop (e.g. off a slider)
    toggleTransport();
  });
  // Delete / Backspace removes the focused window (with a confirmation dialog) —
  // but not while typing in a field, or while a menu / dialog has focus.
  addEventListener('keydown', (e) => {
    if (e.key !== 'Delete' && e.key !== 'Backspace' && e.key !== 'Escape') return;
    if (document.querySelector('.wfx, .bpx')) return;   // a full-screen editor owns these keys
    const ae = document.activeElement;
    const tag = (ae?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || ae?.isContentEditable) return;
    if (ae?.closest?.('[popover]')) return;   // a dropdown / dialog is open
    // Escape clears the selection first; with nothing selected it leaves the
    // sub-patcher on screen for the level above.
    if (e.key === 'Escape') {
      if (selection.size) { e.preventDefault(); clearSelection(); }
      else if (viewScope != null) { e.preventDefault(); showScope(parentOf(node(viewScope))); }
      return;
    }
    if (!effectiveSelection().length) return;
    e.preventDefault();
    deleteSelection();
  });
  // Generate menu: CDP synthesis programs as audio-output-only Generator nodes.
  if ($('m-generate')) dropdown($('m-generate'), () => [
    ...GENERATORS.map((g) => ({ label: g.label, action: () => spawnGenerator(g.id) })),
    { sep: true },   // a rule, not a group header — the code devices aren't CDP programs
    { label: 'Faust generator', action: () => spawnFaust('generator') },
    { label: 'Csound generator', action: () => spawnCsound('generator') },
  ]);
  // Process menu: a breakpoint-envelope generator + the sound-domain effects.
  // (The raw-CLI escape hatch lives in File, with the other Add… commands.)
  dropdown($('m-process'), () => {
    const items = [
      { group: 'Control' },
      { label: 'Breakpoint envelope', action: () => spawnBreakpoint() },
      { label: 'Pick from bank', action: () => spawnPick() },
      { label: 'Gather to bank', action: () => spawnGather() },
    ];
    for (const [cat, list] of effectsByCategory()) {
      const sound = list.filter((e) => e.domain !== 'spectral' || e.pipeline);
      if (!sound.length) continue;
      items.push({ group: cat });
      // ▣ marks bank machinery: the effect produces or consumes a set of sounds
      for (const e of sound) items.push({ label: e.label + (e.multiOut || e.variadicInputs || e.mixChain?.multiInput ? ' ▣' : ''), action: () => spawnTransform(e.id) });
    }
    items.push({ sep: true });   // a rule, not a group header — the code devices aren't a CDP category
    items.push({ label: 'Faust effect', action: () => spawnFaust('effect') });
    items.push({ label: 'Csound effect', action: () => spawnCsound('effect') });
    if (spatialEnabled()) {
      items.push({ group: 'Spatial Audio Framework' });
      items.push({ label: 'SAF Binaural Panner', action: () => spawnSpatialBinauralPanner() });
      items.push({ label: 'SAF VBAP Panner', action: () => spawnSpatialVbap() });
      items.push({ label: 'SAF HOA encode', action: () => spawnSpatialHoaEncode() });
      items.push({ label: 'SAF HOA rotate', action: () => spawnSpatialHoaRotate() });
      items.push({ label: 'SAF HOA binaural', action: () => spawnSpatialHoaBinaural() });
      items.push({ label: 'SAF HOA decode', action: () => spawnSpatialHoaDecode() });
      items.push({ label: 'SAF Room', action: () => spawnSpatialRoom() });
      items.push({ label: 'SAF Convolver', action: () => spawnSpatialConvolver() });
    }
    return items;
  });
  // PVOC menu: the domain I/O bridges at the top, then every spectral process
  // (these all expect a PVOC-analysis input — wire them between Analyse/Resynth).
  if ($('m-pvoc')) dropdown($('m-pvoc'), () => {
    const items = [
      { group: 'Domain I/O' },
      { label: 'PVOC Analyse (audio→spectral)', action: () => spawnPvoc('anal') },
      { label: 'PVOC Resynthesise (spectral→audio)', action: () => spawnPvoc('synth') },
    ];
    for (const [cat, list] of effectsByCategory()) {
      const spec = list.filter((e) => e.domain === 'spectral' && !e.pipeline);
      if (!spec.length) continue;
      items.push({ group: cat });
      for (const e of spec) items.push({ label: e.label, action: () => spawnTransform(e.id) });
    }
    return items;
  });
  // The manual's Reference puts an "Add to patch" button on every effect and
  // generator entry; this is how it drops one on the desktop. Same spawners the
  // menus use, so the node lands where a menu-added one would.
  setManualInsert((kind, id) => {
    const n = kind === 'generator' ? spawnGenerator(id) : spawnTransform(id);
    log(`added ${kind === 'generator' ? genById[id]?.label : byId[id]?.label} from the manual`);
    return n;
  });
  async function setTempoDialog() {
    const res = await gemPrompt('Project tempo <span style="opacity:.6">(20–960 BPM)</span>', String(getBpm()), { ok: 'Set' });
    if (res == null || res === '') return;
    const n = Number(res);
    if (!Number.isFinite(n)) return;
    setBpm(n); log(`tempo: ${getBpm()} BPM`); markDirty();
  }
  if ($('m-view')) dropdown($('m-view'), () => {
    const items = [
      { label: 'Envelope editor…', disabled: !listEnvelopes().length, action: () => openEnvelopeEditor() },
      { label: 'Show Log', checked: logVisible(), action: () => showLog(!logVisible()) },
      { label: 'Show Sampler', checked: keyboardVisible(), disabled: !sampler, action: () => toggleKeyboard() },
      { label: `Zoom in  (${modKey}+)`, action: () => zoomBy(1.2) },
      { label: `Zoom out  (${modKey}−)`, action: () => zoomBy(1 / 1.2) },
      { label: `Reset zoom  (${modKey}0)`, disabled: zoom === 1, action: () => setZoom(1) },
      { label: 'Theme', submenu: () => Object.entries(THEMES).map(([key, t]) => ({ label: t.label, checked: currentTheme() === key, action: () => applyTheme(key) })) },
      { label: 'CRT screen', checked: crt, action: () => setCrt(!crt) },
      { label: 'Font', submenu: () => Object.entries(FONTS).map(([key, f]) => ({ label: f.label, checked: currentFont() === key, action: () => applyFont(key) })) },
      { sep: true },
    ];
    const windows = [];
    for (const n of scopeNodes()) if (n.type !== 'log') {
      windows.push({ label: n.name ? `${n.name} (${titleOf(n)})` : titleOf(n), action: () => revealNode(n) });
    }
    windows.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true }));
    items.push(...windows);
    if (!windows.length) items.push({ label: '(no windows)', disabled: true });
    return items;
  });
  // The local audio store, laid out for inspection: what a browser session has
  // squirrelled away so Sources survive a reload, which of it the open patch is
  // actually using, and the means to listen to it, save it out, or throw it away.
  // Native hosts keep source audio in their own state, so the item stays hidden
  // there rather than showing an always-empty list.
  async function storedAudioDialog() {
    const card = el('div', { class: 'gem-dialog store-dialog' });
    card.setAttribute('popover', 'manual');
    const list = el('div', { class: 'store-list' });
    const total = el('div', { class: 'store-total' });
    const fmtSize = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
    const fmtWhen = (ts) => new Date(ts).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
    let playOff = null;
    const close = () => { detachEsc(); playOff?.(); storeListRefresh = null; card.hidePopover(); card.remove(); };
    // Keys the open patch depends on — deleting one empties that Source on reload.
    // Read live rather than captured, so a sound added a moment ago still gets the
    // warning it deserves.
    const usedKeys = () => new Set([...patch.nodes.values()]
      .filter((n) => n.type === 'source' && n.source.wavKey).map((n) => n.source.wavKey));
    const refresh = async () => {
      const rows = await listWavs();
      const used = usedKeys();
      const scroll = list.scrollTop;   // a redraw after an add or a delete keeps your place
      list.replaceChildren();
      if (!rows.length) list.appendChild(el('div', { class: 'store-row muted', textContent: 'nothing stored' }));
      const tokens = [];
      for (const r of rows) {
        const row = el('div', { class: 'store-row' + (used.has(r.key) ? ' in-use' : '') });
        const play = el('button', { class: 'secondary', type: 'button', textContent: '▶', title: 'Play' });
        const token = { play, bytes: null };
        // The record carries its own audio; fetch it once, on first use.
        const bytesOf = async () => {
          if (token.bytes) return token.bytes;
          const rec = await getWav(r.key);
          return (token.bytes = rec?.bytes || null);
        };
        play.onclick = async () => {
          if (token.bytes && player.isPlaying(token.bytes)) { player.stop(); return; }
          const bytes = await bytesOf();
          if (!bytes) { logError('that audio is no longer in the store'); refresh(); return; }
          const buffer = wavToAudioBuffer(bytes, audioCtx);
          player.play({ token: bytes, buffer, sampleRate: buffer.sampleRate, length: buffer.length, origin: 'node' });
        };
        // The stored thumbnail — the same envelope a restored Source draws — so
        // the list is scannable by shape, not just by file name.
        const thumb = el('canvas', { class: 'store-wave' });
        if (r.wave) requestAnimationFrame(() => drawWaveCache(thumb, r.wave));
        else thumb.style.visibility = 'hidden';
        const rowName = r.name || '(unnamed)';
        // + puts the sound back to work: a new Source window holding it, sharing the
        // stored copy. The counterpart to ↓, which takes it out to a file instead.
        const add = el('button', { class: 'secondary', type: 'button', textContent: '+', title: 'Add to the patch as a Source' });
        add.onclick = () => addStoredToPatch(r.key, r.name);
        row.append(play,
          el('span', { class: 'store-name', textContent: rowName, title: `${rowName}\nstored ${fmtWhen(r.ts)}\n${r.key}` }),
          thumb,
          el('span', { class: 'store-size', textContent: fmtSize(r.len || 0) }),
          add);
        // Double-click a row does the same, since the list reads like a file browser.
        row.addEventListener('dblclick', (e) => {
          if (e.target.closest('button')) return;      // ▶ / + / ↓ / ✕ have their own jobs
          addStoredToPatch(r.key, r.name);
        });
        if (canSaveFile()) {
          const save = el('button', { class: 'secondary', type: 'button', textContent: '↓', title: 'Save to disk' });
          save.onclick = async () => {
            const bytes = await bytesOf();
            if (bytes) saveWav(bytes, wavFileName(r.name || 'stored-audio'));
          };
          row.appendChild(save);
        }
        const del = el('button', { class: 'secondary', type: 'button', textContent: '✕', title: 'Remove from the store' });
        del.onclick = async () => {
          if (usedKeys().has(r.key)) {
            const go = await gemAlert(`<b>${r.name || 'This sound'}</b> is used by a Source in the open patch.<br>Removing it means that Source reopens empty.`,
              [{ label: 'Cancel', value: false }, { label: 'Remove', value: true, primary: true }]);
            if (!go) return;
          }
          await removeWav(r.key);
          refresh();
        };
        row.appendChild(del);
        tokens.push(token);
        list.appendChild(row);
      }
      const bytes = rows.reduce((a, r) => a + (r.len || 0), 0);
      total.replaceChildren(
        el('span', { textContent: `${rows.length} file${rows.length === 1 ? '' : 's'} · ${fmtSize(bytes)}` }),
        el('span', { class: 'muted', textContent: 'stored in browser cache' }));
      list.scrollTop = scroll;
      refreshStoreNote();   // a removal here can take the bottom-bar note away
      playOff?.();
      playOff = player.on(() => { for (const t of tokens) t.play.textContent = t.bytes && player.isPlaying(t.bytes) ? '■' : '▶'; });
    };
    const clearBtn = el('button', { class: 'secondary', type: 'button', textContent: 'Clear all' });
    clearBtn.onclick = async () => {
      const go = await gemAlert('Remove <b>every</b> stored sound?<br>Sources in patches that rely on them will reopen empty.',
        [{ label: 'Cancel', value: false }, { label: 'Clear all', value: true, primary: true }]);
      if (!go) return;
      await clearWavs();
      log('stored audio cleared');
      refresh();
    };
    const doneBtn = el('button', { class: 'ok', type: 'button', textContent: 'Done' });
    doneBtn.onclick = close;
    const detachEsc = escCloses(card, close);
    card.append(
      el('div', { class: 'gem-dialog-inner' },
        el('div', { class: 'gem-dialog-icon', textContent: '⛁' }),
        el('div', { class: 'gem-dialog-msg', style: 'flex:1;min-width:0' },
          el('div', { html: 'Audio Cache' }),
          list, total)),
      el('div', { class: 'gem-dialog-btns' }, clearBtn, doneBtn));
    document.body.appendChild(card);
    card.showPopover();
    doneBtn.focus();
    storeListRefresh = refresh;   // adding a sound from this list redraws it (see addStoredToPatch)
    await refresh();
  }
  if ($('m-options')) dropdown($('m-options'), () => [
    { label: 'Auto Render', checked: autoRender, action: () => setAutoRender(!autoRender) },
    { label: 'SAF spatial audio', checked: spatialEnabled(), action: () => setSpatialEnabled(!spatialEnabled()) },
    { label: 'Sample rate', submenu: () => SR_CHOICES.map((sr) => ({ label: `${sr} Hz`, checked: sessionRate === sr, action: () => setSampleRate(sr) })) },
    { label: `Tempo: ${getBpm()} BPM…`, action: () => setTempoDialog() },
    { label: `Spectral analysis: ${getPvoc().points} / ${getPvoc().overlap}`, submenu: spectralMenu },
    ...(inNativeHost() ? [] : [{ label: 'Stored audio…', action: () => storedAudioDialog() }]),
  ]);
  // Open the GitHub bug tracker in a new window, pre-filling the app version and
  // which context cdp-web is running in — so the report always captures the two
  // things we most need (version + where it was found) without the user hunting
  // for them. The context matches the dropdown options in the issue form.
  function reportBug() {
    const context = inPlugin() ? 'CDP plugin (VST/AU in a DAW)'
      : isEmbedded() ? 'CDP extension (Ableton Live)'
      : 'cdp-web (browser)';
    const q = new URLSearchParams({
      template: 'bug_report.yml',
      version: window.CDP_VERSION || '',
      context,
    });
    window.open('https://github.com/cdp-wasm-suite/cdp-web/issues/new?' + q, '_blank', 'noopener');
  }
  if ($('m-help')) dropdown($('m-help'), () => [
    { label: 'Manual…', action: () => openManual() },
    // Same window, its Reference tab: every effect and generator, listed by
    // catalog name or by CDP program.
    { label: 'Reference…', action: () => openManual('effects/README') },
    { label: 'Release notes…', action: () => openManual('release-notes') },
    { label: 'Report a bug…', action: () => reportBug() },
    { label: 'Bulletin board…', action: () => window.open('https://github.com/orgs/cdp-wasm-suite/discussions', '_blank', 'noopener') },
    { label: 'About cdp-web…', action: () => $('aboutBox').showPopover() },
  ]);
  // On narrow screens the Atari logo opens a compact desk menu. Reuse the live
  // desktop builders so checked/disabled states and the full catalogue stay in
  // sync without maintaining a second set of commands.
  if ($('m-mobile')) {
    const mobileSections = [
      ['File', 'm-file'], ['Edit', 'm-edit'], ['Generate', 'm-generate'],
      ['Process', 'm-process'], ['PVOC', 'm-pvoc'], ['View', 'm-view'],
      ['Options', 'm-options'], ['Help', 'm-help'],
    ];
    dropdown($('m-mobile'), () => mobileSections.map(([label, id]) => ({
      label,
      submenu: () => $(id)?.gemMenuBuilder?.() || [],
    })));
  }
  $('aboutOk').onclick = () => $('aboutBox').hidePopover();
  // Share button, next to ♥ — the one File-menu command worth a permanent cell,
  // since it's the whole point on a phone (where the menu bar is a single icon).
  // It goes when links are meaningless (native host) or unbuildable (no
  // CompressionStream), matching the File ▸ Share patch item.
  if ($('shareBtn')) {
    if (inNativeHost() || !shareSupported()) $('shareBtn').remove();
    else $('shareBtn').onclick = () => shareLink();
  }
  if ($('supportBtn')) $('supportBtn').onclick = () => $('supportBox').showPopover();
  if ($('supportOk')) $('supportOk').onclick = () => $('supportBox').hidePopover();

  // ---- quick-add palette ----------------------------------------------------
  // Double-click the empty desktop (or Cmd/Ctrl-K) → a search box over the whole
  // catalogue. Fuzzy-filter, ↑/↓ + Enter, and the chosen process spawns at the
  // click point. The ranking lives in fuzzy.js so it can later be swapped for a
  // semantic / RAG ranker without touching this UI.
  function buildQuickItems() {
    const out = [];
    const add = (label, kind, make, extra = '', spectral = false) => {
      const it = { label, kind, make, spectral, search: `${label} ${kind} ${extra}${spectral ? ' spectral fft pvoc' : ''}`.toLowerCase() };
      out.push(it); return it;
    };
    const src = add('Audio file source', 'I/O', () => spawnSource(), 'audio file input load');
    add('Output', 'I/O', () => spawnOutput(), 'render play save result');
    add('Breakpoint envelope', 'Control', () => spawnBreakpoint(), 'automation brk lfo');
    add('Pick from bank', 'Control', () => spawnPick(), 'bank item extract leaf index multi-output partition isolate');
    add('Gather to bank', 'Control', () => spawnGather(), 'bank collect combine inputs multi rejoin multimix panorama');
    const pvA = add('PVOC Analyse', 'PVOC', () => spawnPvoc('anal'), 'spectral fft analysis audio to spectral');
    const pvS = add('PVOC Resynthesise', 'PVOC', () => spawnPvoc('synth'), 'spectral fft resynthesis spectral to audio');
    const raw = add('Raw CDP process…', 'Raw', () => spawnRaw(), 'cli command custom');
    // Inside a sub-patcher, its sockets: one Inlet / Outlet per kind of signal.
    if (viewScope != null) {
      for (const kind of IO_KINDS) {
        add(`Inlet (${kind})`, 'Sub-patcher', () => spawnIo('inlet', { kind }), `inlet input socket port sub-patcher ${kind}`);
        add(`Outlet (${kind})`, 'Sub-patcher', () => spawnIo('outlet', { kind }), `outlet output socket port sub-patcher ${kind}`);
      }
    }
    // Pin the audio-file source + the raw escape hatch + the PVOC I/O to the top
    // of the unfiltered list, in this order, with a divider under the group. The
    // source/raw pair matches the File menu's Add… group.
    [src, raw, pvA, pvS].forEach((it, i) => { it.pinned = true; it.pinOrder = i; });
    for (const g of GENERATORS) add(g.label, 'Generator', () => spawnGenerator(g.id), `${g.id} ${g.blurb || ''} synth`);
    add('Faust generator', 'Faust', () => spawnFaust('generator'), 'faust dsp synth code program');
    const ffx = add('Faust effect', 'Faust', () => spawnFaust('effect'), 'faust dsp effect code program');
    ffx.insert = true; ffx.insertKind = 'audio';   // splice onto an audio cable like other audio effects
    add('Csound generator', 'Csound', () => spawnCsound('generator'), 'csound csd orchestra score synth code program script');
    const cfx = add('Csound effect', 'Csound', () => spawnCsound('effect'), 'csound csd orchestra effect code program script');
    cfx.insert = true; cfx.insertKind = 'audio';
    if (spatialEnabled()) {
      for (const [label, make, extra] of [
        ['SAF Binaural Panner', spawnSpatialBinauralPanner, 'binaural panner hrir headphones stereo gesture'],
        ['SAF VBAP Panner', spawnSpatialVbap, 'ambisonic speaker panner vbap gesture'],
        ['SAF HOA encode', spawnSpatialHoaEncode, 'ambisonic hoa encode bformat ambix sn3d'],
        ['SAF HOA rotate', spawnSpatialHoaRotate, 'ambisonic hoa rotate yaw pitch roll bformat ambix'],
        ['SAF HOA binaural', spawnSpatialHoaBinaural, 'ambisonic hoa binaural decode hrir headphones stereo bformat ambix'],
        ['SAF HOA decode', spawnSpatialHoaDecode, 'ambisonic hoa decode speaker sad'],
        ['SAF Room', spawnSpatialRoom, 'room reverb shoebox image source reflections acoustics simulation ambisonic hoa'],
        ['SAF Convolver', spawnSpatialConvolver, 'convolution convolve impulse response ir reverb cabinet fft partitioned true stereo'],
      ]) {
        const it = add(label, 'SAF', () => make(), `${extra} spatial wasm saf`);
        it.insert = true; it.insertKind = 'audio';
      }
    }
    for (const [cat, list] of effectsByCategory()) {
      for (const e of list) {
        const spectral = e.domain === 'spectral' && !e.pipeline;
        const bankOut = !!e.multiOut, bankIn = !!(e.variadicInputs || e.mixChain?.multiInput);
        const it = add(e.label, cat, () => spawnTransform(e.id),
          `${e.program || ''} ${e.id} ${e.blurb || ''}${bankOut || bankIn ? ' bank multi' : ''}`, spectral);
        it.bankOut = bankOut; it.bankIn = bankIn;
        // Splice-able onto a matching cable — except multiOut effects, whose
        // bank output can't feed the audio input the cable's far end expects.
        if (!e.multiOut) { it.insert = true; it.insertKind = spectral ? 'spectral' : 'audio'; }
      }
    }
    return out;
  }
  function spawnAt(make, clientX, clientY) {
    const n = make();
    if (n && n.el) {
      const r = canvas.getBoundingClientRect();
      const x = Math.max(0, Math.round((clientX - r.left) / zoom - 24));
      const y = Math.max(0, Math.round((clientY - r.top) / zoom - 14));
      n.x = x; n.y = y; n.el.style.left = x + 'px'; n.el.style.top = y + 'px';
      updateCablesFor(n.id); persist();
    }
    return n;
  }

  let qpal = null;
  function quickPalette() {
    if (qpal) return qpal;
    const input = el('input', { class: 'qopen-input', type: 'text', placeholder: 'Search processes…', spellcheck: false });
    const list = el('div', { class: 'qopen-list' });
    const box = el('div', { class: 'qopen' }, input, list);
    box.setAttribute('popover', 'auto');
    document.body.appendChild(box);
    let items = [], filtered = [], sel = 0, atX = 0, atY = 0, curOpts = {};

    const hl = (text, pos) => {
      const span = el('span', { class: 'qopen-label' });
      const set = new Set(pos || []);
      for (let i = 0; i < text.length; i++) span.append(set.has(i) ? el('b', { textContent: text[i] }) : document.createTextNode(text[i]));
      return span;
    };
    const render = () => {
      list.innerHTML = '';
      if (!filtered.length) { list.append(el('div', { class: 'qopen-empty', textContent: 'no matches' })); return; }
      filtered.forEach((it, i) => {
        const right = el('span', { class: 'qopen-right' });
        if (it.spectral) right.append(el('span', { class: 'qopen-spec', title: 'Spectral — wire between PVOC Analyse and Resynthesise', textContent: '◈ spectral' }));
        if (it.bankOut) right.append(el('span', { class: 'qopen-spec', title: 'Produces a bank of sounds — wire its ▣ output to a Pick node or an Output', textContent: '▣ bank out' }));
        if (it.bankIn) right.append(el('span', { class: 'qopen-spec', title: 'Takes extra sounds on a ▣ bank input — from a Gather node or a multi-output effect', textContent: '▣ bank in' }));
        right.append(el('span', { class: 'qopen-kind', textContent: it.kind }));
        const row = el('div', { class: 'qopen-item' + (i === sel ? ' sel' : '') + (it._sep ? ' qopen-pinsep' : '') }, hl(it.label, it._pos), right);
        row.addEventListener('mousedown', (e) => { e.preventDefault(); choose(i); });
        row.addEventListener('mousemove', () => { if (sel !== i) { sel = i; mark(); } });
        list.append(row);
      });
      list.children[sel]?.scrollIntoView({ block: 'nearest' });
    };
    const mark = () => {   // cheap selection move without rebuilding rows
      [...list.children].forEach((r, i) => r.classList.toggle('sel', i === sel));
      list.children[sel]?.scrollIntoView({ block: 'nearest' });
    };
    const filter = () => {
      const pool = curOpts.filter ? items.filter(curOpts.filter) : items;
      const q = input.value.trim();
      if (!q) {
        const pinned = pool.filter((it) => it.pinned).sort((a, b) => a.pinOrder - b.pinOrder);
        const rest = pool.filter((it) => !it.pinned).sort((a, b) => a.label.localeCompare(b.label));
        filtered = [...pinned, ...rest];
        filtered.forEach((it) => { it._pos = []; it._sep = false; });
        if (pinned.length) pinned[pinned.length - 1]._sep = true;   // divider under the pinned group
      } else {
        const scored = [];
        for (const it of pool) {
          const m = fuzzyMatch(q, it.label);
          if (m) { it._score = m.score; it._pos = m.positions; scored.push(it); continue; }
          const km = fuzzyMatch(q, it.search);                 // fall back to keywords
          if (km) { it._score = km.score - 12; it._pos = []; scored.push(it); }
        }
        scored.sort((a, b) => b._score - a._score);
        filtered = scored.slice(0, 100);
        filtered.forEach((it) => { it._sep = false; });   // no pinned divider while searching
      }
      sel = 0; render();
    };
    const choose = (i) => { const it = filtered[i]; close(); if (it) (curOpts.onChoose ? curOpts.onChoose(it) : spawnAt(it.make, atX, atY)); };
    const close = () => { try { box.hidePopover(); } catch {} };
    input.addEventListener('input', filter);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, filtered.length - 1); mark(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); mark(); }
      else if (e.key === 'Enter') { e.preventDefault(); choose(sel); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
    });

    qpal = {
      open(x, y, opts = {}) {
        curOpts = opts; items = buildQuickItems(); atX = x; atY = y;
        input.value = ''; input.placeholder = opts.placeholder || 'Search processes…';
        filter();
        box.showPopover();
        const bw = box.offsetWidth || 360, bh = box.offsetHeight || 320;
        box.style.left = Math.max(8, Math.min(x, innerWidth - bw - 8)) + 'px';
        box.style.top = Math.max(8, Math.min(y, innerHeight - bh - 8)) + 'px';
        input.focus();
      },
    };
    return qpal;
  }
  const openQuickAdd = (x, y) => quickPalette().open(x, y);
  // Open the palette to splice a process into `edge`, filtered to its domain.
  function openInsertPalette(edge) {
    if (!patch.edges.includes(edge)) { hideInsertNow(); return; }   // the cable went away under the +
    insertBtn.style.display = 'none';
    const kind = portKind(node(edge.from.node), edge.from.port);
    const r = canvas.getBoundingClientRect();
    const mid = edge.pathEl.getPointAtLength(edge.pathEl.getTotalLength() / 2);   // canvas units
    quickPalette().open(r.left + mid.x * zoom, r.top + mid.y * zoom, {
      placeholder: `Insert ${kind} process…`,
      filter: (it) => it.insert && it.insertKind === kind,
      onChoose: (it) => insertOnCable(edge, it, mid),
    });
  }
  // Splice a new node into a cable: A→B becomes A→N→B (ports must match kind).
  function insertOnCable(edge, item, mid) {
    if (!patch.edges.includes(edge)) return;   // the cable was removed meanwhile
    const from = { ...edge.from }, to = { ...edge.to };
    const n = item.make();
    if (!n || !n.el) return;
    const w = n.el.offsetWidth || 200;
    n.x = Math.max(0, Math.round(mid.x - w / 2));
    n.y = Math.max(0, Math.round(mid.y - 18));
    n.el.style.left = n.x + 'px'; n.el.style.top = n.y + 'px';
    removeEdge(edge);
    const inPort = n.inPorts?.[0]?.name || 'in';
    const outPort = outPortsOf(n)[0]?.name || 'out';
    addEdge(from, { node: n.id, port: inPort });
    addEdge({ node: n.id, port: outPort }, to);
    updateCablesFor(n.id); persist();
  }
  desktop.addEventListener('dblclick', (e) => {
    if (e.target.closest('.gwin')) return;   // window dbl-clicks (roll-up) keep their behaviour
    openQuickAdd(e.clientX, e.clientY);
  });
  // Right-click on the empty canvas: our own menu (see openNodeMenu for nodes).
  // Editable fields keep their native menu so copy/paste/spellcheck stay
  // available. Over a node's body (its title bar has its own menu and stops
  // propagation) we just suppress the native menu without drawing one.
  desktop.addEventListener('contextmenu', (e) => {
    if (e.target.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')) return;
    e.preventDefault();
    if (e.target.closest('.gwin')) return;
    const cx = e.clientX, cy = e.clientY;
    const r = canvas.getBoundingClientRect();
    const pt = { x: (cx - r.left) / zoom, y: (cy - r.top) / zoom };   // canvas-unit anchor for Paste here
    const ioMenu = (type) => IO_KINDS.map((kind) => ({ label: kind, action: () => { if (spawnAt(() => spawnIo(type, { kind }), cx, cy)) recordHistory(); } }));
    openMenuAt(cx, cy, () => [
      { label: 'Add node…', action: () => openQuickAdd(cx, cy) },
      ...(viewScope != null ? [
        { label: 'Add inlet', submenu: () => ioMenu('inlet') },
        { label: 'Add outlet', submenu: () => ioMenu('outlet') },
      ] : []),
      { label: 'Paste here', disabled: !clipboard, action: () => paste(pt) },
      { sep: true },
      { label: `Select all  (${modKey}A)`, action: () => setSelection(scopeNodes().filter((n) => n.type !== 'log').map((n) => n.id)) },
      { label: `Arrange nodes  (${modKey}L)`, action: () => applyAutoLayout() },
      { sep: true },
      { label: 'Zoom to fit', action: () => zoomToFit() },
      { label: `Reset zoom  (${modKey}0)`, disabled: zoom === 1, action: () => setZoom(1) },
      ...(viewScope != null ? [{ sep: true }, { label: `Up to ${parentOf(node(viewScope)) == null ? 'the main patch' : subLabel(node(parentOf(node(viewScope))))}`, action: () => showScope(parentOf(node(viewScope))) }] : []),
    ]);
  });
  // ---- marquee (rubber-band) selection on the empty canvas ------------------
  // Track live pointers over the canvas so a second finger (pinch-zoom /
  // two-finger pan on touch) aborts an in-progress marquee instead of trapping
  // the gesture or spawning one rubber-band per finger.
  const livePointers = new Set();
  let abortMarquee = null;
  addEventListener('pointerup', (e) => livePointers.delete(e.pointerId));
  addEventListener('pointercancel', (e) => livePointers.delete(e.pointerId));
  canvas.addEventListener('pointerdown', (e) => {
    livePointers.add(e.pointerId);
    if (livePointers.size > 1) { abortMarquee?.(); return; }   // multi-touch → let the browser pinch/pan
    if (e.target.closest('.gwin, .gport, .cable, .cable-insert')) return;   // windows / ports / cables own their pointers
    // Finger drags pan the scrollable desktop and never draw a rubber band.
    // Tapping a node still selects that one node in makeWindow() above; tapping
    // empty space simply clears the current selection.
    if (e.pointerType === 'touch') { clearSelection(); return; }
    if (e.button !== 0) return;
    const d = canvas.getBoundingClientRect();
    const x0 = e.clientX - d.left, y0 = e.clientY - d.top;
    const additive = e.shiftKey;
    let box = null;
    canvas.setPointerCapture(e.pointerId);
    const teardown = () => { canvas.removeEventListener('pointermove', mv); canvas.removeEventListener('pointerup', up); abortMarquee = null; };
    // Called when a later pointer turns this into a pinch: drop the rubber-band
    // and release capture so the browser owns the gesture.
    abortMarquee = () => { teardown(); box?.remove(); box = null; try { canvas.releasePointerCapture(e.pointerId); } catch {} };
    const mv = (ev) => {
      const x1 = ev.clientX - d.left, y1 = ev.clientY - d.top;
      if (!box && Math.abs(x1 - x0) < 4 && Math.abs(y1 - y0) < 4) return;   // below the click/drag threshold
      if (!box) { box = el('div', { class: 'marquee' }); canvas.appendChild(box); }
      box.style.left = Math.min(x0, x1) + 'px'; box.style.top = Math.min(y0, y1) + 'px';
      box.style.width = Math.abs(x1 - x0) + 'px'; box.style.height = Math.abs(y1 - y0) + 'px';
    };
    const up = (ev) => {
      teardown();
      if (!box) { if (!additive) clearSelection(); return; }   // a bare click on empty canvas clears
      box.remove();
      const x1 = ev.clientX - d.left, y1 = ev.clientY - d.top;
      // The box is drawn in screen px; /zoom to compare against canvas-unit node coords.
      const l = Math.min(x0, x1) / zoom, t = Math.min(y0, y1) / zoom, R = Math.max(x0, x1) / zoom, B = Math.max(y0, y1) / zoom;
      const hit = [];
      for (const m of patch.nodes.values()) {
        if (!m.el || m.type === 'log' || !inScope(m)) continue;
        if (m.x <= R && m.x + m.el.offsetWidth >= l && m.y <= B && m.y + m.el.offsetHeight >= t) hit.push(m.id);   // AABB overlap
      }
      if (additive) { for (const id of hit) selection.add(id); syncSelectionClass(); if (hit.length) setFocus(hit[hit.length - 1]); }
      else setSelection(hit);
    };
    canvas.addEventListener('pointermove', mv); canvas.addEventListener('pointerup', up);
  });
  addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openQuickAdd(Math.round(innerWidth / 2 - 180), 110); }
  });

  const titleOf = (n) => ({
    source: 'Source', output: 'Output', pvocAnalyse: 'PVOC Analyse', pvocResynth: 'PVOC Resynthesise', breakpoint: 'Breakpoint',
    pick: 'Pick', gather: 'Gather', subpatch: 'Sub-patcher', inlet: 'Inlet', outlet: 'Outlet',
  }[n.type]) || (n.type === 'transform' ? byId[n.effectId].label
    : n.type === 'generator' ? (genById[n.genId]?.label || 'Generator')
    : isCodeNode(n) ? `${CODE_LANGS[n.type].name} ${n.codeKind === 'generator' ? 'generator' : 'effect'}`
    : n.type === 'rawTransform' ? 'Raw: ' + n.raw.program
    : SPATIAL_TITLES[n.type] || n.type);

  // ---- boot -----------------------------------------------------------------
  // Measure the menu bar live so the desktop's bottom meets the docks exactly
  // (a hard-coded height left a thin gap above the Log when the font/border
  // didn't sum to it). Fires on first layout and on every font/theme change.
  const menubarEl = document.querySelector('.menubar');
  if (menubarEl) new ResizeObserver(() => {
    document.documentElement.style.setProperty('--menubar-h', menubarEl.offsetHeight + 'px');
  }).observe(menubarEl);
  initTempo();                   // restore project tempo from localStorage
  initTooltips();                // custom hover tooltips for any [data-tip] / title:
  initTouchGestures();           // touch double-tap → dblclick, long press → contextmenu
  ensureLog(false);              // dock exists but hidden
  // Mount the sampler keyboard but keep it hidden; a restored patch re-shows it
  // via loadPatch() if it was saved with the sampler open (serialize sets it).
  try { if (sampler) { const kb = ensureKeyboard(); kb.hide(); } } catch {}
  // When embedded in a host (the #cdpHost session hash, see host-bridge.js),
  // ignore the previous session and always boot a clean default graph, so the
  // host's injected audio lands in a single Source node rather than alongside a
  // restored one (and so no async restore clobbers the injection).
  const embedded = isEmbedded();
  // A share link (#patch=…, see share.js) — ignored inside native hosts, whose
  // state comes from #cdpHost / the plugin's own graph push instead.
  const shareParam = embedded || inPlugin() ? null : getShareParam();
  // Claim it now, synchronously: a PWA launched *by* this link also gets it
  // through the launch queue a moment later, and only one of the two should ask.
  lastShareParam = shareParam;
  // A link arriving after boot — pasted into the address bar of a tab already
  // here (a same-document navigation: no reload, so nothing else fires).
  addEventListener('hashchange', () => { openShareFromUrl(location.hash); });
  const saved = embedded ? null : readSaved();     // a patch from a previous session, if any
  // Installed-PWA file handling (manifest `file_handlers`, Chrome/Edge desktop):
  // double-clicking a .cdp in Finder/Explorer launches the app with the file in
  // the launch queue. Chrome holds the params until setConsumer runs, so this is
  // registered here rather than inside the async restore below — and the flag
  // stops that restore from clobbering the launched patch if the session's
  // autosave resolves last. `focus-existing` in the manifest means a second
  // double-click reuses this window and fires the consumer again instead of
  // reloading, so the same path serves both cold launch and already-open.
  let launchPending = false;
  if (!inNativeHost() && 'launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      const h = params?.files?.[0];
      // No file means a captured link (a scanned QR, a link followed elsewhere)
      // routed to this window by `focus-existing`, which focuses without
      // navigating — so the URL only exists here, in targetURL.
      if (!h) { if (params?.targetURL) openShareFromUrl(params.targetURL); return; }
      launchPending = true;
      try {
        loadPatch(JSON.parse(await (await h.getFile()).text()), { resetSample: true });
        patchHandle = h;   // after loadPatch, which clears the previous handle
        setNameFromFile(h.name);
        persist();         // the launched file becomes the session, as Open does
        log(`opened ${h.name}`);
      } catch (e) { logError(`could not open ${h.name}: ${e.message}`); }
    });
  }
  const spawnDefaultGraph = () => {
    // A host "no graph" reply can also arrive for an empty preset while an editor
    // is already open, so replace the existing document rather than adding to it.
    const loadSerial = ++patchLoadSerial;
    applyingPatch = true;
    for (const n of [...patch.nodes.values()]) if (n.type !== 'log') removeNode(n);
    resetScope();
    const s = spawnSource(); s.x = 30; s.y = 20; s.el.style.left = '30px'; s.el.style.top = '20px';
    const o = spawnOutput(); o.x = 560; o.y = 20; o.el.style.left = '560px'; o.el.style.top = '20px';
    if (loadSerial === patchLoadSerial) applyingPatch = false;
    persist();
    recordHistory();   // baseline so the first edit is undoable
    log('ready — Process ▸ add a transform, drag cables port→port, then Run.');
  };
  // Nothing to restore or open → show the default Source + Output straight away.
  // Plugin mode waits for CDPLoadGraph/CDPNoGraph after SUIRDY instead: creating a
  // default eagerly would overwrite the native graph on every editor reopen.
  if (!saved && !shareParam && !inPlugin()) spawnDefaultGraph();
  // Startup document selection: with nothing to restore it is settled right
  // now; a saved session or share link settles at the end of the async boot
  // below, after the engine loads. Programmatic clients (webmcp.js) hold
  // their edits until this flips, so the deferred loadPatch can't silently
  // replace what an agent just built.
  if (!saved && !shareParam) window.__patchRestored = true;
  (async () => {
    try {
      [programList, spectralSet] = await Promise.all([cdp.programs(), cdp.spectralPrograms().then((s) => new Set(s))]);
    } catch (e) { logError('could not load program manifest: ' + e.message); }
    await cdp.load('synth').then(() => { window.__cdpReady = true; log('CDP modules ready.'); })
      .catch((e) => { logError('load error: ' + e.message); window.showServingHint?.(); });
    // Restore state once modules + program list are ready (tone sources
    // regenerate via synth; raw nodes need the program list). A share link wins
    // over the previous session, but asks first — opening it replaces the
    // autosaved patch on the next edit.
    if (shareParam) {
      let opened = false;
      try {
        const data = await decodeShare(shareParam);
        if (!data || data.app !== 'cdp-web-patch' || !Array.isArray(data.nodes)) throw new Error('not a cdp-web patch');
        const choice = !saved ? 'open' : await gemAlert(
          'Open the <b>shared patch</b> from this link?<br>It replaces the patch from your previous session.',
          [{ label: 'Cancel', value: 'cancel' }, { label: 'Open', value: 'open', primary: true }],
        );
        if (choice === 'open') {
          if (Number(data.v) > 1) log('this shared patch is from a newer cdp-web — loading what it can.');
          loadPatch(data, { resetSample: true });
          persist();   // the link's patch becomes the session, as the dialog promised
          opened = true;
          log('loaded shared patch from link.');
        }
      } catch (e) { logError('could not open the shared link: ' + e.message); }
      stripShareParam();   // the address bar shouldn't imply the link still drives the session
      if (!opened && !launchPending) {
        if (saved) { loadPatch(saved); log('restored patch from last session (File ▸ New patch to start over).'); }
        else spawnDefaultGraph();
      }
    } else if (saved && !launchPending) { loadPatch(saved); log('restored patch from last session (File ▸ New patch to start over).'); }
    window.__patchRestored = true;   // startup document selection settled
  })();
  // ---- programmatic edit surface --------------------------------------------
  // Where a node's parameter definitions live: the catalog for effects and
  // generators, the compiled control list for a Faust device (plus its Duration
  // row when it's a generator), the built-in Item row for Pick.
  // The live code-device node `id`, optionally of one language.
  function codeNode(id, lang = null) {
    const n = patch.nodes.get(id);
    if (!n) throw new Error(`no node '${id}'`);
    if (!isCodeNode(n) || (lang && n.type !== lang)) {
      throw new Error(`node '${id}' is not a ${lang ? CODE_LANGS[lang].name : 'Faust or Csound'} node`);
    }
    return n;
  }
  function paramDefsOf(n) {
    if (n.type === 'transform') return byId[n.effectId]?.params || [];
    if (n.type === 'generator') return genById[n.genId]?.params || [];
    if (isCodeNode(n)) {
      return [...(n.params || []), ...(n.nIn === 0 ? [{ name: 'dur', label: 'Duration (s)' }] : [])];
    }
    if (n.type === 'pick') return [{ name: 'index', label: 'Item' }];
    if (SPATIAL_TYPES.has(n.type)) return n.spatialParams || [];
    return [];
  }
  // Set one parameter programmatically, through the same widgets a user drives —
  // a slider gets its value set and an 'input' dispatched (range.oninput writes
  // state, updates the readout, marks the graph stale; the browser clamps to the
  // row's bounds like a real drag), a discrete param drives its hidden <select>
  // ('change' runs the state write and gemSelect's label sync). Returns the value
  // actually applied, which may differ from the request by clamping.
  function setNodeParam(n, name, value) {
    const defs = paramDefsOf(n);
    const p = defs.find((d) => d.name === name);
    if (!p) throw new Error(`no param '${name}' on node ${n.id} — its params are: ${defs.map((d) => d.name).join(', ') || '(none)'}`);
    if (n.state?.envs?.[name]) throw new Error(`param '${name}' on ${n.id} is driven by an envelope — remove the envelope first`);
    if (inEdge(patch, n.id, 'param:' + name)) throw new Error(`param '${name}' on ${n.id} is driven by a cable — disconnect it first`);
    const head = [...n.el.querySelectorAll('.prow-head')]
      .find((h) => h.querySelector('.prow-label')?.textContent.trim() === p.label);
    if (p.choices) {
      const sel = head?.querySelector('select');
      if (!sel) throw new Error(`param '${name}' on ${n.id} has no control`);
      sel.value = String(value);
      if (sel.value !== String(value)) {
        throw new Error(`'${value}' is not a choice for '${name}' — choices are: ${p.choices.map(([l, v]) => `${v} (${l})`).join(', ')}`);
      }
      sel.dispatchEvent(new Event('change'));
      return n.state.values[name];
    }
    const range = head?.querySelector('input[type=range]');
    if (range) {
      range.value = String(value);
      range.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      // No widget on screen (e.g. the window is rebuilding): write the state
      // directly so the edit still lands.
      n.state.values[name] = Number(value);
      markDirty();
    }
    return n.state.values[name];
  }
  // Cable two nodes from string / { node, port } refs. Ports default to the out
  // port and the first input the connection validates against. Pre-validates so a
  // failure carries CDP's reason + fix hint (addEdge only returns a boolean).
  function connectByRef(fromRef, toRef) {
    const norm = (ref) => {
      const r = typeof ref === 'string' ? { node: ref } : { ...ref };
      if (!node(r.node)) throw new Error(`no node '${r.node}' — nodes are: ${[...patch.nodes.keys()].join(', ')}`);
      return r;
    };
    const from = norm(fromRef), to = norm(toRef);
    if (!from.port) from.port = outPortsOf(node(from.node))[0]?.name || 'out';
    if (!to.port) {
      const inputs = (node(to.node).inPorts || []).map((p) => p.name);
      to.port = inputs.find((pn) => validateConnection(patch, from, { node: to.node, port: pn }).ok) || inputs[0] || 'in';
    }
    const v = validateConnection(patch, from, to);
    if (!v.ok) {
      const hint = connectHint(from, to, v.reason);
      throw new Error('cannot connect: ' + v.reason + (hint ? ` (${hint})` : ''));
    }
    addEdge(from, to);
    return { from, to };
  }
  // expose the patch round-trip + edit surface for the headless tests, the
  // WebMCP tools (webmcp.js) and power users
  window.__patch = {
    serialize, loadPatch, undo, redo,
    arrange: applyAutoLayout,
    zoomToFit,
    hist: () => ({ len: history.length, i: histIndex }),
    nodes: () => [...patch.nodes.values()].filter((n) => n.type !== 'log'),
    edges: () => patch.edges.map((e) => ({ from: { ...e.from }, to: { ...e.to } })),
    node,
    paramDefs: (id) => { const n = node(id); return n ? paramDefsOf(n) : []; },
    // Spawn from a serializeNode()-shaped spec (position optional — cascades like
    // a menu add). Returns the live node.
    addNode: (spec) => {
      const n = spawnFromSpec(spec);
      if (!n) throw new Error(`could not create node of type '${spec?.type}'`);
      if (Number.isFinite(spec.x) && Number.isFinite(spec.y)) {
        n.x = spec.x; n.y = spec.y; n.el.style.left = spec.x + 'px'; n.el.style.top = spec.y + 'px';
      }
      revealNode(n);
      markDirty();
      return n;
    },
    connect: connectByRef,
    disconnect: (fromRef, toRef) => {
      const f = typeof fromRef === 'string' ? { node: fromRef } : fromRef;
      const t = typeof toRef === 'string' ? { node: toRef } : toRef;
      const e = patch.edges.find((x) => x.from.node === f.node && x.to.node === t.node
        && (!f.port || x.from.port === f.port) && (!t.port || x.to.port === t.port));
      if (!e) {
        const list = patch.edges.map((x) => `${x.from.node}:${x.from.port} → ${x.to.node}:${x.to.port}`).join('; ');
        throw new Error(`no such cable — existing cables: ${list || '(none)'}`);
      }
      removeEdge(e);
    },
    removeNodeById: (id) => {
      const n = node(id);
      if (!n) throw new Error(`no node '${id}'`);
      // Same guard the UI's delete applies (requestRemove): the last Output is
      // the only place to Run and save, so it stays.
      if (n.type === 'output' && [...patch.nodes.values()].filter((x) => x.type === 'output').length <= 1) {
        throw new Error("the last Output node can't be deleted — add another with {type:'output'} first");
      }
      removeNode(n);
    },
    setParam: (id, name, value) => {
      const n = node(id);
      if (!n) throw new Error(`no node '${id}'`);
      return setNodeParam(n, name, value);
    },
    // Generator free-text data (chord notes, click times…): fill the node's
    // <textarea> and dispatch 'input', the same path a user's typing takes.
    setData: (id, text) => {
      const n = node(id);
      if (!n) throw new Error(`no node '${id}'`);
      // The data box specifically: an open envelope editor on the same node has a
      // breakpoint-table textarea of its own, which may come first.
      const ta = n.el.querySelector('textarea.node-data');
      if (!ta) throw new Error(`node ${id} has no data text box`);
      ta.value = text;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    },
    // Code devices (Faust / Csound). `lang`, when given, also checks the
    // node's language so a tool can't edit Faust through the Csound surface.
    setCode: (id, code, lang = null) => codeNode(id, lang).setCode(code),
    setCodePreset: (id, preset, lang = null) => codeNode(id, lang).setPreset(preset),
    compileCode: async (id, lang = null) => await codeNode(id, lang).compileCode(),
    setFaustCode: (id, code) => codeNode(id, 'faust').setCode(code),
    setFaustPreset: (id, preset) => codeNode(id, 'faust').setPreset(preset),
    compileFaust: async (id) => await codeNode(id, 'faust').compileCode(),
    newPatch,
    reveal: (id) => { const n = node(id); if (n) revealNode(n); },
    bpm: getBpm,
    pvoc: getPvoc,
    setPvoc: setSpectral,
  };
  // Plugin mode: accept a graph restored from the host's plugin state. The host may
  // push it before the CDP WASM modules finish loading (tone/raw nodes need them),
  // so defer the load until __cdpReady. registerGraphHandler replays any graph that
  // already arrived (cached in index.html), so ordering vs. the host push is safe.
  if (inPlugin() && typeof window.registerGraphHandler === 'function') {
    window.registerGraphHandler((data) => {
      if (!data) {
        spawnDefaultGraph();
        return;
      }
      const apply = () => {
        try { loadPatch(data, { resetSample: true }); log('restored patch from host state.'); }
        catch (e) { logError('host graph load failed: ' + e.message); }
      };
      if (window.__cdpReady) apply();
      else { const iv = setInterval(() => { if (window.__cdpReady) { clearInterval(iv); apply(); } }, 50); }
    });
    // Tell the host we're ready to receive initial state. The host defers its param
    // and graph pushes until this arrives, because the WebView page load races the
    // host's poll timer — pushing before our globals/handlers exist would be lost.
    try { IPlugSendMsg({ msg: 'SUIRDY' }); } catch { /* bridge unavailable */ }
  }
  // Minimal host-integration surface, consumed by host-bridge.js when the app is
  // embedded in a native WebView host (e.g. a DAW extension). Inert in normal use.
  window.__cdpHost = {
    // Load external audio (WAV Uint8Array) into a SINGLE Source node: reuse an
    // existing empty source (e.g. the default one) if present, else the first
    // source, else create one — so embedding never leaves a stray empty source.
    setSource: (wav, name) => {
      // Main-patch Sources first: the host's audio belongs at the top level.
      const sources = [...patch.nodes.values()].filter((n) => n.type === 'source')
        .sort((a, b) => (parentOf(a) == null ? 0 : 1) - (parentOf(b) == null ? 0 : 1));
      const target = sources.find((n) => !n.source || !n.source.wav) || sources[0];
      if (target && target.setWav) { target.setWav(wav, name); return target; }
      return promoteToSource(wav, name);
    },
    // The most recently rendered Output result (WAV Uint8Array), or null.
    getResult: () => lastResult,
    // Run the first Output node and return its rendered WAV (or null).
    render: async () => {
      const out = [...patch.nodes.values()].find((n) => n.type === 'output');
      return out ? await out.run() : null;
    },
    // True once the CDP WASM modules have finished loading.
    ready: () => !!window.__cdpReady,
    // Let the host place its own action button(s) in every Output node's footer,
    // in place of the (host-irrelevant) Drag button. `factory` is
    // (outputNode) => Element | Element[]; called per node, now and for future
    // Output nodes. Passing null clears it.
    registerOutputAction: (factory) => {
      outputActionFactory = factory || null;
      for (const n of patch.nodes.values()) if (n.type === 'output') applyOutputAction(n);
    },
  };
}
