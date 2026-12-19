// The app, WebMCP, manual and offline patch tools share this catalog.
// Importing the spatial metadata does not initialise the SAF runtime.
import { EFFECTS, GENERATORS, ENVELOPE_PARAMS } from 'cdp-wasm';
import { SPATIAL_POSITION_PARAMS, SPATIAL_ROTATION_PARAMS, SPATIAL_ROOM_PARAMS,
  ROOM_MATERIALS, SAF_DEFAULT_HRIR_URL } from '../dsp/spatial.js';
import { createCatalog } from './node-catalog.js';

export const IO_KINDS = ['audio', 'spectral', 'bank', 'breakpoint'];
// Output channels follow list order. Positive azimuth points left.
export const SPATIAL_LAYOUTS = {
  stereo: '30 0, -30 0',
  quad: '45 0, -45 0, 135 0, -135 0',
  octagon: '22.5 0, -22.5 0, 67.5 0, -67.5 0, 112.5 0, -112.5 0, 157.5 0, -157.5 0',
};
const audio = { in: ['audio'] };
function native(type, label, blurb, fields, inputs, out, extra = {}) {
  return { id: type, type, label, blurb, category: 'Patcher', fields, params: [],
    runtime: 'cdp-web', channels: 'signal-dependent', ports: { inputs, outputs: out ? { out } : {} }, ...extra };
}
const choices = (value, ...choices) => ({ default: value, choices });
const range = (value, min, max, integer = false) => ({ default: value, min, max, integer });
const norm = choices(1, 0, 1);
// An empty order on a decoder or rotator means infer it from the input.
const autoOrder = { ...range('', 0, 10, true), auto: true };
const hrirUrl = { default: SAF_DEFAULT_HRIR_URL, text: true };
const speakers = { layout: choices('stereo', ...Object.keys(SPATIAL_LAYOUTS), 'custom'),
  speakerText: { default: SPATIAL_LAYOUTS.stereo, text: true } };
function saf(type, label, channels, params, settings, inputs = audio) {
  const rules = { schemaVersion: choices(2, 2), ...settings };
  const defaults = Object.fromEntries(Object.entries(rules).map(([k, v]) => [k, v.default]));
  return native(type, 'SAF ' + label, channels, params.length ? ['spatial', 'state'] : ['spatial'], inputs, 'audio',
    { category: 'Spatial', runtime: 'SAF', channels, params, defaults, settings: rules,
      ...(settings.layout ? { layouts: SPATIAL_LAYOUTS } : {}) });
}

export const NATIVE_NODES = [
  native('source', 'Source', 'Load audio from a URL, file, tone or pulses.', ['source'], {}, 'audio'),
  native('output', 'Output', 'Render audio or a bank of sounds.', ['output'], { in: ['audio', 'bank'] }, null),
  native('pvocAnalyse', 'PVOC Analyse', 'Convert audio to spectral frames.', [], audio, 'spectral', { runtime: 'cdp-wasm' }),
  native('pvocResynth', 'PVOC Resynthesise', 'Convert spectral frames back to audio.', [], { in: ['spectral'] }, 'audio', { runtime: 'cdp-wasm' }),
  native('pick', 'Pick', 'Select one sound from a bank.', ['pick'], { in: ['bank'] }, 'audio',
    { config: { values: { index: 1 } }, params: [{ name: 'index', label: 'Item', min: 1, default: 1 }] }),
  native('gather', 'Gather', 'Collect audio inputs in1…inN into a bank.', ['gather'], { in1: ['audio'], in2: ['audio'] }, 'bank',
    { config: { inputs: 2 }, params: [{ name: 'inputs', label: 'Inputs', min: 2, max: 64, default: 2 }] }),
  native('breakpoint', 'Breakpoint', 'Drive a param:name socket with a curve.', ['bp'], {}, 'breakpoint',
    { config: { vnorm: true, tnorm: true, text: '0 0.15\n0.5 1\n1 0.15' } }),
  native('rawTransform', 'Raw CDP', 'Run a CDP program with raw arguments and optional data.', ['raw'],
    { ...audio, in2: ['audio'] }, 'audio', { runtime: 'cdp-wasm', config: { program: 'modify', args: 'speed 1 $IN $OUT 2', data: '' } }),
  ...['Faust', 'Csound'].map(lang => native(lang.toLowerCase(), lang, 'Code generator or effect. Ports and parameters depend on compilation.',
    [lang.toLowerCase()], audio, 'audio', { runtime: lang })),
  native('subpatch', 'Sub-patcher', 'Nested graph with named ports from its inlets and outlets.', ['sub'], {}, null, { config: { nodes: [], edges: [] } }),
  native('inlet', 'Inlet', 'Inside a subpatch only. Exposes a parent input named in1, in2, …', ['io'], {}, 'audio', { config: { name: 'in1', kind: 'audio' }, kinds: IO_KINDS }),
  native('outlet', 'Outlet', 'Inside a subpatch only. Exposes a parent output named out1, out2, …', ['io'], audio, null, { config: { name: 'out1', kind: 'audio' }, kinds: IO_KINDS }),
  saf('spatialBinauralPanner', 'Binaural Panner', 'Mono to stereo headphones with HRIRs.', SPATIAL_POSITION_PARAMS,
    { hrirUrl, updateIntervalMs: range(3, 1, 5000, true) }),
  saf('spatialVbap', 'VBAP Panner', 'Mono to speaker feeds using VBAP.', SPATIAL_POSITION_PARAMS,
    { ...speakers, dimension: choices(0, 0, 2, 3), updateIntervalMs: range(10, 1, 5000, true) }),
  saf('spatialHoaEncode', 'HOA Encode', 'Mono to ACN HOA, (order + 1)² channels.', SPATIAL_POSITION_PARAMS,
    { order: range(1, 0, 10, true), norm }),
  saf('spatialHoaRotate', 'HOA Rotate', 'Rotate ACN HOA while preserving order.', SPATIAL_ROTATION_PARAMS,
    { order: autoOrder, rollPitchYaw: choices(0, 0, 1) }),
  saf('spatialHoaBinaural', 'HOA Binaural', 'ACN HOA to stereo headphones with HRIRs.', [], { order: autoOrder, norm, hrirUrl }),
  saf('spatialHoaDecode', 'HOA Decode', 'ACN HOA to speaker feeds using SAD.', [], { ...speakers, order: autoOrder, norm }),
  saf('spatialRoom', 'Room', 'Mono to ACN HOA using a shoebox room model.', SPATIAL_ROOM_PARAMS,
    { length: range(8, 1, 100), width: range(6, 1, 100), height: range(3, 1, 100),
      material: choices('plaster', ...Object.keys(ROOM_MATERIALS)), listenerX: range(0.3, 0, 1),
      listenerY: range(0.5, 0, 1), listenerZ: range(0.5, 0, 1), irTime: range(0.5, 0.05, 3),
      order: range(1, 0, 7, true), norm }),
  saf('spatialConvolver', 'Convolver', 'Audio plus impulse response on ir. Mono, matching channels or true stereo.', [],
    { wet: range(1, 0, 4), dry: range(0, 0, 4), normalise: choices(1, 0, 1) }, { ...audio, ir: ['audio'] }),
];

export const NODE_REGISTRY = createCatalog({ EFFECTS, GENERATORS, ENVELOPE_PARAMS }, NATIVE_NODES);
export const SPATIAL_TYPES = new Set(NATIVE_NODES.filter(n => n.runtime === 'SAF').map(n => n.type));
export const NODE_TYPES = ['transform', 'generator', ...NATIVE_NODES.map(n => n.type)];
