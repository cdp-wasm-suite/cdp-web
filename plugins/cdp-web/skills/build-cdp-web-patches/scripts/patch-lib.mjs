import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { loadCatalog } from './_resolve.mjs';
import { nativeNodes, nodeTypes, registry } from './registry.mjs';
import { nodePorts, spatialSettingsFor } from './node-catalog.mjs';

export const DEFAULT_BASE_URL = 'https://cdp-web.app';
const clone = (value) => JSON.parse(JSON.stringify(value));
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const slug = (value) => String(value || 'patch').toLowerCase().normalize('NFKD')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'patch';

export function patchFileName(patch) {
  return slug(patch?.metadata?.name) + '.cdp';
}

function spectralEffect(effect) {
  return effect?.domain === 'spectral' && !effect.pipeline;
}

function normalizeEnvelopes(envs, owner) {
  if (envs == null) return {};
  if (typeof envs !== 'object' || Array.isArray(envs)) throw new Error(`${owner}.envs must be an object.`);
  return Object.fromEntries(Object.entries(envs).map(([name, envelope]) => {
    // Authoring shorthand: CDP breakpoint text uses real seconds and real values.
    // Native cdp-web documents always store the axis flags alongside the text.
    if (typeof envelope === 'string') return [name, { vnorm: false, tnorm: false, text: envelope }];
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      throw new Error(`${owner}.envs.${name} must be breakpoint text or an envelope object.`);
    }
    return [name, clone(envelope)];
  }));
}

function normalizeSource(source, id, x, y) {
  if (!source || typeof source !== 'object') throw new Error('A source object is required.');
  const type = source.type || source.kind;
  if (type === 'generator' || type === 'gen') {
    const generatorId = source.generatorId || source.genId || source.generator || source.id;
    return {
      id, type: 'generator', x, y,
      gen: {
        id: generatorId,
        values: { ...(source.values || {}) },
        envs: normalizeEnvelopes(source.envs, `generator ${generatorId || ''}`),
        ...(source.data !== undefined ? { data: source.data } : {}),
        ...(source.analyse !== undefined ? { analyse: source.analyse } : {}),
      },
    };
  }
  if (type === 'url') {
    return { id, type: 'source', x, y, source: { kind: 'url', url: source.url, name: source.name || source.url } };
  }
  if (type === 'file') {
    return { id, type: 'source', x, y, source: { kind: 'file', name: source.name } };
  }
  if (type === 'tone' || type === 'pulse' || type === 'pulses') {
    // cdp-web regenerates only 'tone' and 'pulses' on load; 'pulse' would open silent.
    const kind = type === 'tone' ? 'tone' : 'pulses';
    return { id, type: 'source', x, y, source: { kind, freq: source.freq, dur: source.dur, name: source.name } };
  }
  throw new Error(`Unsupported source kind "${type || ''}".`);
}

function metadataFrom(spec) {
  const supplied = spec.metadata && typeof spec.metadata === 'object' ? clone(spec.metadata) : {};
  if (spec.name != null) supplied.name = spec.name;
  if (spec.description != null) supplied.description = spec.description;
  if (spec.category != null) supplied.category = spec.category;
  return Object.keys(supplied).length ? supplied : undefined;
}

function basePatch(spec, nodes, edges) {
  const patch = { app: 'cdp-web-patch', v: 1, nodes, edges };
  // cdp-web can measure the real rendered windows, so generated patches ask it
  // to replace these fallback coordinates and fit the resulting graph on open.
  // The hint is one-shot: cdp-web omits it when the user subsequently saves.
  if (spec.view !== false) {
    const supplied = spec.view && typeof spec.view === 'object' && !Array.isArray(spec.view) ? spec.view : {};
    patch.view = {
      arrange: supplied.arrange ?? true,
      fit: supplied.fit ?? true,
    };
  }
  const metadata = metadataFrom(spec);
  if (metadata) patch.metadata = metadata;
  if (spec.tempo != null) patch.tempo = Number(spec.tempo);
  if (spec.sampler) patch.sampler = true;
  return patch;
}

function makeIds() {
  let n = 0;
  return (prefix = 'n') => `${prefix}${++n}`;
}

export function buildLinearPatch(spec, catalog) {
  const effects = new Map(catalog.EFFECTS.map((effect) => [effect.id, effect]));
  const nodes = [];
  const edges = [];
  const next = makeIds();
  let x = Number(spec.layout?.x) || 40;
  const y = Number(spec.layout?.y) || 150;
  const dx = Number(spec.layout?.spacing) || 220;
  const add = (node) => { nodes.push(node); x += dx; return node.id; };
  const link = (from, to, fromPort = 'out', toPort = 'in') => edges.push({ from: { node: from, port: fromPort }, to: { node: to, port: toPort } });

  let previous = add(normalizeSource(spec.source, next(), x, y));
  let domain = 'audio';
  for (const step of spec.steps || []) {
    const effectId = step.effectId || step.effect || step.fx;
    const effect = effects.get(effectId);
    if (!effect) throw new Error(`Unknown effect "${effectId}".`);
    if ((effect.inputs || 1) > 1 || effect.variadicInputs || effect.mixChain?.multiInput) {
      throw new Error(`Effect "${effectId}" is not linear; use kind "two-input" or "graph".`);
    }
    const spectral = spectralEffect(effect);
    if (spectral && domain === 'audio') {
      const id = add({ id: next(), type: 'pvocAnalyse', x, y });
      link(previous, id); previous = id; domain = 'spectral';
    } else if (!spectral && domain === 'spectral') {
      const id = add({ id: next(), type: 'pvocResynth', x, y });
      link(previous, id); previous = id; domain = 'audio';
    }
    const id = add({
      id: next(), type: 'transform', x, y, effectId,
      state: { values: { ...(step.values || {}) }, envs: normalizeEnvelopes(step.envs, `effect ${effectId}`), ...(step.unlocked ? { unlocked: true } : {}) },
    });
    link(previous, id); previous = id; domain = spectral ? 'spectral' : 'audio';
  }
  if (domain === 'spectral') {
    const id = add({ id: next(), type: 'pvocResynth', x, y });
    link(previous, id); previous = id;
  }
  const output = add({ id: next(), type: 'output', x, y });
  link(previous, output);
  return basePatch(spec, nodes, edges);
}

export function buildTwoInputPatch(spec, catalog) {
  const effects = new Map(catalog.EFFECTS.map((effect) => [effect.id, effect]));
  const effectSpec = spec.effect && typeof spec.effect === 'object' ? spec.effect : { effectId: spec.effect };
  const effectId = effectSpec.effectId || effectSpec.effect || effectSpec.fx;
  const effect = effects.get(effectId);
  if (!effect) throw new Error(`Unknown effect "${effectId}".`);
  if ((effect.inputs || 1) < 2) throw new Error(`Effect "${effectId}" does not have an in2 input.`);
  if (!Array.isArray(spec.sources) || spec.sources.length !== 2) throw new Error('A two-input patch requires exactly two sources.');

  const spectral = spectralEffect(effect);
  const nodes = [];
  const edges = [];
  const next = makeIds();
  const add = (node) => { nodes.push(node); return node.id; };
  const link = (from, to, fromPort = 'out', toPort = 'in') => edges.push({ from: { node: from, port: fromPort }, to: { node: to, port: toPort } });
  let a = add(normalizeSource(spec.sources[0], next(), 40, 80));
  let b = add(normalizeSource(spec.sources[1], next(), 40, 320));
  if (spectral) {
    const aa = add({ id: next(), type: 'pvocAnalyse', x: 270, y: 80 }); link(a, aa); a = aa;
    const bb = add({ id: next(), type: 'pvocAnalyse', x: 270, y: 320 }); link(b, bb); b = bb;
  }
  const transform = add({
    id: next(), type: 'transform', x: 500, y: 200, effectId,
    state: { values: { ...(effectSpec.values || {}) }, envs: normalizeEnvelopes(effectSpec.envs, `effect ${effectId}`), ...(effectSpec.unlocked ? { unlocked: true } : {}) },
  });
  link(a, transform, 'out', 'in');
  link(b, transform, 'out', 'in2');
  let previous = transform;
  if (spectral) {
    previous = add({ id: next(), type: 'pvocResynth', x: 730, y: 200 });
    link(transform, previous);
  }
  const output = add({ id: next(), type: 'output', x: spectral ? 960 : 730, y: 200 });
  link(previous, output);
  return basePatch(spec, nodes, edges);
}

function normalizeGraphNode(input, index) {
  if (!input || typeof input !== 'object') throw new Error(`Graph node ${index + 1} is not an object.`);
  const id = input.id || `n${index + 1}`;
  const x = finite(input.x) ? input.x : 40 + index * 220;
  const y = finite(input.y) ? input.y : 150;
  const type = input.type;
  let out;
  if (type === 'url' || type === 'file' || type === 'tone' || type === 'pulse' || type === 'pulses') out = normalizeSource(input, id, x, y);
  else if (type === 'effect') {
    const effectId = input.effectId || input.effect || input.fx;
    out = { id, type: 'transform', x, y, effectId, state: { values: { ...(input.values || {}) }, envs: normalizeEnvelopes(input.envs, `effect ${effectId || ''}`), ...(input.unlocked ? { unlocked: true } : {}) } };
  }
  else if (type === 'generator' && !input.gen) out = normalizeSource({ ...input, kind: 'generator' }, id, x, y);
  else if (nodeTypes.has(type)) out = { ...clone(input), id, x, y };
  else throw new Error(`Unsupported graph node type "${type || ''}" for ${id}.`);
  const spec = nativeNodes.get(type);
  if (spec?.runtime === 'SAF') {
    out.spatial = spatialSettingsFor(spec, input.spatial);
    if (spec.params.length || input.state || input.values || input.envs) {
      out.state = { ...out.state, values: { ...(input.state?.values ?? input.values) },
        envs: normalizeEnvelopes(input.state?.envs ?? input.envs, id) };
      delete out.values;
      delete out.envs;
    }
  }
  return out;
}

function normalizeEdge(edge) {
  if (Array.isArray(edge)) {
    if (edge.length < 2) throw new Error('Edge arrays must contain [from, to].');
    return { from: { node: edge[0], port: edge[2] || 'out' }, to: { node: edge[1], port: edge[3] || 'in' } };
  }
  if (typeof edge?.from === 'string' && typeof edge?.to === 'string') {
    return { from: { node: edge.from, port: edge.fromPort || 'out' }, to: { node: edge.to, port: edge.toPort || 'in' } };
  }
  if (edge?.from?.node && edge?.to?.node) return clone(edge);
  throw new Error('Edges must use [from, to], {from, to}, or native cdp-web endpoints.');
}

function addSpectralAdapters(nodes, edges, catalog) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  let seq = 0;
  const uniqueId = (prefix) => { let id; do { id = `_${prefix}${++seq}`; } while (byId.has(id)); return id; };
  const result = [];
  for (const edge of edges) {
    const fromNode = byId.get(edge.from.node);
    const toNode = byId.get(edge.to.node);
    if (!fromNode || !toNode) { result.push(edge); continue; }
    const fromKind = nodePorts(fromNode, catalog).outputs[edge.from.port];
    const inputs = nodePorts(toNode, catalog).inputs;
    const accepted = Object.hasOwn(inputs, edge.to.port) ? inputs[edge.to.port] : [];
    let type = null;
    if (fromKind === 'audio' && !accepted.includes('audio') && accepted.includes('spectral')) type = 'pvocAnalyse';
    else if (fromKind === 'spectral' && !accepted.includes('spectral') && accepted.includes('audio')) type = 'pvocResynth';
    if (!type) { result.push(edge); continue; }
    const id = uniqueId(type === 'pvocAnalyse' ? 'anal' : 'resynth');
    const adapter = {
      id, type,
      x: Math.round(((Number(fromNode.x) || 0) + (Number(toNode.x) || 0)) / 2),
      y: Math.round(((Number(fromNode.y) || 0) + (Number(toNode.y) || 0)) / 2),
    };
    nodes.push(adapter); byId.set(id, adapter);
    result.push(
      { from: clone(edge.from), to: { node: id, port: 'in' } },
      { from: { node: id, port: 'out' }, to: clone(edge.to) },
    );
  }
  return result;
}

export function buildGraphPatch(spec, catalogInput) {
  const catalog = registry(catalogInput);
  function graph(input, adapt) {
    const nodes = (input.nodes || []).map(normalizeGraphNode);
    for (const node of nodes) {
      if (node.type === 'subpatch' && node.sub) node.sub = graph(node.sub, node.sub.autoAdaptSpectral ?? adapt);
    }
    const edges = (input.edges || input.connections || []).map(normalizeEdge);
    return { nodes, edges: adapt ? addSpectralAdapters(nodes, edges, catalog) : edges };
  }
  const { nodes, edges } = graph(spec, spec.autoAdaptSpectral !== false);
  return basePatch(spec, nodes, edges);
}

export async function buildPatch(spec, { cwd = process.cwd(), catalog = null } = {}) {
  const loaded = catalog || await loadCatalog(cwd);
  const kind = spec.kind || (spec.source ? 'linear' : 'graph');
  if (kind === 'linear') return buildLinearPatch(spec, loaded);
  if (kind === 'two-input' || kind === 'twoInput') return buildTwoInputPatch(spec, loaded);
  if (kind === 'graph') return buildGraphPatch(spec, loaded);
  throw new Error(`Unknown patch spec kind "${kind}".`);
}

function checkParams(owner, values, envs, params, allowedEnvs, unlocked, errors, warnings) {
  const byName = new Map((params || []).map((param) => [param.name, param]));
  const effective = Object.fromEntries((params || []).map((param) => [param.name, values?.[param.name] ?? param.default]));
  for (const [name, value] of Object.entries(values || {})) {
    const param = byName.get(name);
    if (!param) { errors.push(`${owner}: unknown parameter "${name}".`); continue; }
    if (param.choices) {
      const allowed = param.choices.map((choice) => String(choice[1]));
      if (!allowed.includes(String(value))) errors.push(`${owner}.${name}: expected one of ${allowed.join(', ')}.`);
      continue;
    }
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) { errors.push(`${owner}.${name}: expected a finite number.`); continue; }
    let min = unlocked ? param.hardMin : param.min;
    let max = unlocked ? param.hardMax : param.max;
    // A parameter may also carry srcMin/srcMax — a bound measured from the input
    // sound — and the effect a minSrcDur, the shortest source it works on at all
    // (see paramRange in cdp-wasm). Deliberately not applied here: a patch is
    // validated without audio, and min/max remain the catalog's answer when no
    // source is known. cdp-web re-checks these once a sound is actually cabled in.
    // Sibling-derived limits describe hard CDP constraints and apply even when
    // the cdp-web UI's curated slider ranges are unlocked.
    if (typeof param.minOf === 'function') {
      const dynamic = Number(param.minOf(effective));
      if (Number.isFinite(dynamic)) min = min == null ? dynamic : Math.max(min, dynamic);
    }
    if (typeof param.maxOf === 'function') {
      const dynamic = Number(param.maxOf(effective));
      if (Number.isFinite(dynamic)) max = max == null ? dynamic : Math.min(max, dynamic);
    }
    if (min != null && numeric < min) errors.push(`${owner}.${name}: ${numeric} is below ${min}${unlocked ? ' (unlocked hard limit)' : ''}.`);
    if (max != null && numeric > max) errors.push(`${owner}.${name}: ${numeric} is above ${max}${unlocked ? ' (unlocked hard limit)' : ''}.`);
  }
  if (envs != null && (typeof envs !== 'object' || Array.isArray(envs))) {
    errors.push(`${owner}.envs must be an object of cdp-web envelopes.`);
    return;
  }
  for (const [name, envelope] of Object.entries(envs || {})) {
    if (!byName.has(name)) errors.push(`${owner}: envelope targets unknown parameter "${name}".`);
    else if (!allowedEnvs.has(name)) errors.push(`${owner}.${name}: this parameter does not accept an envelope.`);
    validateEnvelope(`${owner}.${name}`, envelope, errors);
  }
  if (unlocked) warnings.push(`${owner}: parameter ranges are unlocked; cdp-web may accept values outside the curated UI range.`);
}

function validateEnvelope(owner, envelope, errors) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    errors.push(`${owner}: envelope must be an object with text and axis flags, not bare breakpoint text.`);
    return;
  }
  if (typeof envelope.text !== 'string') {
    errors.push(`${owner}: envelope.text must be a string.`);
    return;
  }
  for (const flag of ['vnorm', 'tnorm', 'norm']) {
    if (envelope[flag] != null && typeof envelope[flag] !== 'boolean') errors.push(`${owner}: envelope.${flag} must be boolean.`);
  }
  if (envelope.tunit != null && envelope.tunit !== 'beat') errors.push(`${owner}: envelope.tunit must be "beat" when supplied.`);
  const lines = envelope.text.split('\n').map((line) => line.trim()).filter(Boolean);
  const points = [];
  for (const [index, line] of lines.entries()) {
    const fields = line.split(/[\s,]+/).map(Number);
    if (fields.length !== 2 || !fields.every(Number.isFinite)) {
      errors.push(`${owner}: envelope line ${index + 1} must contain exactly two finite numbers.`);
      continue;
    }
    points.push(fields);
  }
  if (points.length < 2) errors.push(`${owner}: envelope must contain at least two valid points.`);
  for (let i = 1; i < points.length; i++) {
    if (points[i][0] <= points[i - 1][0]) {
      errors.push(`${owner}: envelope times must increase strictly.`);
      break;
    }
  }
  const legacyNorm = envelope.vnorm === undefined && envelope.tnorm === undefined ? envelope.norm : undefined;
  const vnorm = envelope.vnorm !== false && legacyNorm !== false;
  const tnorm = envelope.tnorm !== false && legacyNorm !== false;
  if (vnorm && points.some(([, value]) => value < 0 || value > 1)) errors.push(`${owner}: normalised values must stay between 0 and 1; set vnorm:false for real values.`);
  if (tnorm && points.some(([time]) => time < 0 || time > 1)) errors.push(`${owner}: normalised times must stay between 0 and 1; set tnorm:false for seconds.`);
}

export async function validatePatch(patch, { cwd = process.cwd(), catalog = null, shareable = false } = {}) {
  const loaded = catalog || await loadCatalog(cwd);
  const portCatalog = registry(loaded);
  return validateGraph(patch, { portCatalog, shareable }, false);
}

// Only infer orders along unambiguous SAF paths. Files, compiled devices and
// mixed inputs may carry any channel count and need a render to check them.
function checkSpatialRouting(byId, edges, errors, warnings) {
  const sources = new Map();
  for (const edge of edges) {
    if (!edge?.to || !edge.from) continue;
    const key = edge.to.node + ':' + (edge.to.port || 'in');
    if (!sources.has(key)) sources.set(key, []);
    sources.get(key).push(byId.get(edge.from.node));
  }
  for (const node of byId.values()) {
    const spec = nativeNodes.get(node.type);
    if (spec?.runtime !== 'SAF') continue;
    const inputs = sources.get(node.id + ':in');
    if (!inputs) warnings.push(`node ${node.id}: connect audio to in before rendering.`);
    if (spec.ports.inputs.ir && !sources.has(node.id + ':ir'))
      errors.push(`node ${node.id}: SAF Convolver needs an impulse response on ir.`);
    if (!spec.settings.order?.auto || inputs?.length !== 1) continue;
    let upstream = inputs[0];
    const seen = new Set();
    while (upstream?.type === 'spatialHoaRotate' && !seen.has(upstream)) {
      seen.add(upstream);
      const previous = sources.get(upstream.id + ':in');
      upstream = previous?.length === 1 ? previous[0] : null;
    }
    if (!['spatialHoaEncode', 'spatialRoom'].includes(upstream?.type)) continue;
    const settings = { ...nativeNodes.get(upstream.type).defaults, ...upstream.spatial };
    const order = node.spatial?.order;
    if (order != null && order !== '' && Number(order) !== settings.order)
      errors.push(`node ${node.id}: HOA order ${order} differs from upstream order ${settings.order}. Leave order blank to infer it.`);
    if (spec.settings.norm && (node.spatial?.norm ?? spec.defaults.norm) !== settings.norm)
      warnings.push(`node ${node.id}: HOA normalization differs from ${upstream.id}. Check norm before rendering.`);
  }
}

function validateGraph(patch, context, nested) {
  const { portCatalog, shareable } = context;
  const ioNames = new Set();
  const errors = [];
  const warnings = [];

  if (!patch || typeof patch !== 'object') return { ok: false, errors: ['Patch must be a JSON object.'], warnings };
  if (!nested && patch.app !== 'cdp-web-patch') errors.push('app must be "cdp-web-patch".');
  if (!nested && patch.v !== 1) errors.push('v must be 1.');
  if (!Array.isArray(patch.nodes)) errors.push('nodes must be an array.');
  if (!Array.isArray(patch.edges)) errors.push('edges must be an array.');
  if (patch.tempo != null && (!finite(patch.tempo) || patch.tempo <= 0)) errors.push('tempo must be a positive number.');
  if (patch.view != null) {
    if (typeof patch.view !== 'object' || Array.isArray(patch.view)) errors.push('view must be an object.');
    else {
      if (patch.view.arrange != null && typeof patch.view.arrange !== 'boolean') errors.push('view.arrange must be boolean.');
      if (patch.view.fit != null && typeof patch.view.fit !== 'boolean') errors.push('view.fit must be boolean.');
    }
  }
  if (errors.length) return { ok: false, errors, warnings };

  const byId = new Map();
  for (const node of patch.nodes) {
    const label = node?.id ? `node ${node.id}` : 'node without id';
    if (!node || typeof node !== 'object') { errors.push('Every node must be an object.'); continue; }
    if (typeof node.id !== 'string' || !node.id) errors.push(`${label}: id must be a non-empty string.`);
    else if (byId.has(node.id)) errors.push(`${label}: duplicate id.`);
    else byId.set(node.id, node);
    if (!nodeTypes.has(node.type)) errors.push(`${label}: unsupported type "${node.type || ''}".`);
    if (!finite(node.x) || !finite(node.y)) errors.push(`${label}: x and y must be finite numbers.`);

    if (node.type === 'source') {
      const source = node.source || {};
      if (source.kind === 'pulse') errors.push(`${label}: source kind "pulse" opens silent in cdp-web — use "pulses".`);
      else if (!['url', 'file', 'tone', 'pulses'].includes(source.kind)) errors.push(`${label}: unsupported source kind "${source.kind || ''}".`);
      if (source.kind === 'url') {
        if (typeof source.url !== 'string' || !source.url) errors.push(`${label}: URL source requires source.url.`);
        else {
          try {
            const parsed = new URL(source.url, DEFAULT_BASE_URL);
            if (!['http:', 'https:'].includes(parsed.protocol)) errors.push(`${label}: URL source must use HTTP or HTTPS.`);
            if (shareable && !/^https:\/\//i.test(source.url)) {
              warnings.push(/^audio\//.test(source.url)
                ? `${label}: relative "${source.url}" resolves to cdp-web's bundled audio — fine for cdp-web.app, not portable elsewhere.`
                : `${label}: use an absolute HTTPS audio URL for a portable share link.`);
            }
          } catch { errors.push(`${label}: source.url is not a valid URL.`); }
        }
      } else if (shareable && source.kind === 'file') warnings.push(`${label}: disk audio does not travel in a share link and will open empty elsewhere.`);
    } else if (node.type === 'generator') {
      const generator = portCatalog.get(node.gen?.id);
      if (generator?.type !== 'generator') errors.push(`${label}: unknown generator "${node.gen?.id || ''}".`);
      else checkParams(label, node.gen?.values, node.gen?.envs, generator.params, new Set(generator.envelopeParams), !!node.gen?.unlocked, errors, warnings);
    } else if (node.type === 'transform') {
      const effect = portCatalog.get(node.effectId);
      if (effect?.type !== 'transform') errors.push(`${label}: unknown effect "${node.effectId || ''}".`);
      else checkParams(label, node.state?.values, node.state?.envs, effect.params, new Set(effect.envelopeParams), !!node.state?.unlocked, errors, warnings);
    } else if (node.type === 'faust' || node.type === 'csound') {
      const device = node[node.type];
      if (!['effect', 'generator'].includes(device?.kind)) errors.push(`${label}: ${node.type}.kind must be "effect" or "generator".`);
      if (typeof device?.code !== 'string' || !device.code.trim()) errors.push(`${label}: requires non-empty ${node.type}.code.`);
      warnings.push(`${label}: ${nativeNodes.get(node.type).label} is structurally validated only. Compile and render in cdp-web.`);
    } else if (nativeNodes.get(node.type)?.runtime === 'SAF') {
      const spec = portCatalog.get(node.type);
      try { spatialSettingsFor(spec, node.spatial); }
      catch (error) { errors.push(`${label}: ${error.message}`); }
      checkParams(label, node.state?.values, node.state?.envs, spec.params, new Set(spec.envelopeParams), false, errors, warnings);
    } else if (node.type === 'subpatch') {
      const inner = validateGraph(node.sub, context, true);
      errors.push(...inner.errors.map(e => label + ': ' + e));
      warnings.push(...inner.warnings.map(w => label + ': ' + w));
    } else if (node.type === 'inlet' || node.type === 'outlet') {
      const name = node.io?.name;
      const prefix = node.type === 'inlet' ? 'in' : 'out';
      if (!nested) errors.push(`${label}: ${node.type} belongs inside a subpatch.`);
      if (typeof name !== 'string' || !name.startsWith(prefix) || ioNames.has(name)) errors.push(`${label}: expected a unique ${prefix} port name.`);
      ioNames.add(name);
      if (!nativeNodes.get(node.type).kinds.includes(node.io?.kind ?? 'audio')) errors.push(`${label}: invalid io.kind.`);
    } else if (node.type === 'breakpoint') {
      if (typeof node.bp?.text !== 'string') errors.push(`${label}: breakpoint requires bp.text.`);
    } else if (node.type === 'rawTransform') {
      if (typeof node.raw?.program !== 'string' || !node.raw.program) errors.push(`${label}: raw transform requires raw.program.`);
      if (typeof node.raw?.args !== 'string') errors.push(`${label}: raw transform requires raw.args as a string.`);
    } else if (node.type === 'pick') {
      const index = node.pick?.values?.index ?? 1;
      if (!Number.isInteger(index) || index < 1) errors.push(`${label}: pick.values.index must be a positive integer.`);
    } else if (node.type === 'gather') {
      const count = Number(node.gather?.inputs ?? nativeNodes.get(node.type).config.inputs);
      if (!Number.isInteger(count) || count < 2 || count > 64) errors.push(`${label}: gather.inputs must be an integer from 2 to 64.`);
    }
  }

  const incoming = new Map();
  const adjacency = new Map([...byId.keys()].map((id) => [id, []]));
  const edgeKeys = new Set();
  for (const [index, edge] of patch.edges.entries()) {
    const label = `edge ${index + 1}`;
    const fromNode = byId.get(edge?.from?.node);
    const toNode = byId.get(edge?.to?.node);
    if (!fromNode) { errors.push(`${label}: unknown source node "${edge?.from?.node || ''}".`); continue; }
    if (!toNode) { errors.push(`${label}: unknown target node "${edge?.to?.node || ''}".`); continue; }
    const fromPort = edge.from.port || 'out';
    const toPort = edge.to.port || 'in';
    const fromPorts = nodePorts(fromNode, portCatalog);
    const toPorts = nodePorts(toNode, portCatalog);
    const fromKind = Object.hasOwn(fromPorts.outputs, fromPort) && fromPorts.outputs[fromPort];
    if (!fromKind) errors.push(`${label}: ${fromNode.id} has no output port "${fromPort}".`);
    let accepted = Object.hasOwn(toPorts.inputs, toPort) && toPorts.inputs[toPort];
    // Code device ports come from the compiled DSP (its declared source count and its
    // sliders), which structural validation cannot see — accept the shapes
    // cdp-web can build and leave the existence check to the app.
    if (!accepted && ['faust', 'csound'].includes(toNode.type)) {
      if (/^in(?:[2-9]|[1-9]\d+)$/.test(toPort)) {
        accepted = ['audio'];
        warnings.push(`${label}: ${toNode.id}.${toPort} exists only if the ${toNode.type} DSP declares that many audio inputs — verify in cdp-web.`);
      } else if (/^param:./.test(toPort)) {
        accepted = ['breakpoint'];
        warnings.push(`${label}: ${toNode.id}.${toPort} exists only if the compiled ${toNode.type} DSP has that slider — verify in cdp-web.`);
      }
    }
    if (!accepted) errors.push(`${label}: ${toNode.id} has no input port "${toPort}".`);
    else if (fromKind && !accepted.includes(fromKind)) errors.push(`${label}: cannot connect ${fromKind} from ${fromNode.id} to ${accepted.join('/')} ${toNode.id}.${toPort}.`);
    const key = `${fromNode.id}:${fromPort}>${toNode.id}:${toPort}`;
    if (edgeKeys.has(key)) warnings.push(`${label}: duplicate connection ${key}.`);
    edgeKeys.add(key);
    adjacency.get(fromNode.id)?.push(toNode.id);
    incoming.set(toNode.id, (incoming.get(toNode.id) || 0) + 1);
  }

  const visiting = new Set();
  const visited = new Set();
  const visit = (id) => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    for (const next of adjacency.get(id) || []) if (visit(next)) return true;
    visiting.delete(id); visited.add(id); return false;
  };
  if ([...byId.keys()].some(visit)) errors.push('Graph contains a cycle; cdp-web patches must be acyclic.');
  checkSpatialRouting(byId, patch.edges, errors, warnings);
  const outputs = patch.nodes.filter((node) => node?.type === 'output');
  if (!nested && !outputs.length) errors.push('Patch has no Output node.');
  else if (!nested && !outputs.some((node) => incoming.has(node.id))) warnings.push('No Output node is connected.');

  return { ok: errors.length === 0, errors, warnings };
}

export function encodePatchPayload(patch) {
  return deflateRawSync(Buffer.from(JSON.stringify(patch))).toString('base64url');
}

export function decodePatchPayload(payload) {
  return JSON.parse(inflateRawSync(Buffer.from(payload, 'base64url')).toString('utf8'));
}

export function patchUrl(patch, baseUrl = DEFAULT_BASE_URL) {
  const base = new URL(baseUrl);
  base.hash = 'patch=' + encodePatchPayload(patch);
  return base.href;
}

// Mirrors shareParamFromText() in cdp-web/src/core/share.js: the payload out of
// a whole link, a bare fragment, or surrounding prose.
export function sharePayloadFromText(text) {
  const match = /(?:^|[#&?])patch=([^&\s]+)/.exec(String(text || ''));
  if (match) return decodeURIComponent(match[1]);
  const bare = String(text || '').trim();
  return /^[A-Za-z0-9_-]+$/.test(bare) ? bare : null;
}

// Everything cdp-web does to a link before it can open it, with the failures
// named. Node's Buffer.from(.., 'base64url') is lenient where the browser's
// atob() throws, so the alphabet and length are checked explicitly first.
export function verifySharePayload(payload) {
  const errors = [];
  const warnings = [];
  const text = String(payload || '');
  if (!text) return { ok: false, errors: ['No patch= payload found in the input.'], warnings, patch: null };

  const illegal = [...new Set(text.replace(/[A-Za-z0-9_-]/g, ''))];
  if (illegal.length) {
    const shown = illegal.map((ch) => (/\s/.test(ch) ? JSON.stringify(ch) : ch)).join(' ');
    errors.push(`Payload contains characters outside the base64url alphabet: ${shown}`);
    if (illegal.some((ch) => '+/='.includes(ch))) errors.push('Looks like standard base64 — the fragment must use base64url (- and _, no padding).');
    if (illegal.some((ch) => /\s/.test(ch))) errors.push('The payload was wrapped or split across lines; it must be one unbroken string.');
  }
  if (text.length % 4 === 1) errors.push(`Payload length ${text.length} is impossible for base64 (length % 4 === 1) — characters were dropped or added in transit.`);
  if (errors.length) return { ok: false, errors, warnings, patch: null };

  const bytes = Buffer.from(text, 'base64url');
  if (bytes.toString('base64url') !== text) {
    return { ok: false, errors: ['Payload is not well-formed base64url; it does not survive a decode/re-encode round trip.'], warnings, patch: null };
  }

  let json;
  try {
    json = inflateRawSync(bytes).toString('utf8');
  } catch (error) {
    errors.push(`Payload is not a complete deflate-raw stream (${error.message}) — the link is truncated or corrupt.`);
    return { ok: false, errors, warnings, patch: null };
  }

  let patch;
  try {
    patch = JSON.parse(json);
  } catch (error) {
    errors.push(`Payload decompressed but is not valid JSON (${error.message}) — the link is corrupt partway through.`);
    return { ok: false, errors, warnings, patch: null };
  }

  if (!patch || patch.app !== 'cdp-web-patch') errors.push('Decoded JSON is not a cdp-web patch (app !== "cdp-web-patch"); cdp-web will refuse it.');
  else if (!Array.isArray(patch.nodes)) errors.push('Decoded patch has no nodes array; cdp-web will refuse it.');
  if (errors.length) return { ok: false, errors, warnings, patch };
  if (Number(patch.v) > 1) warnings.push(`Patch declares v${patch.v}; cdp-web v1 will load only what it understands.`);
  return { ok: true, errors, warnings, patch };
}

// Full check of a link as it would be handed to a user: decode it, then run the
// decoded patch through the same validator as validate-patch.mjs --shareable.
export async function verifyShareUrl(text, options = {}) {
  const payload = sharePayloadFromText(text);
  const decoded = verifySharePayload(payload);
  if (!decoded.ok) {
    // cdp-web's regex stops at whitespace too, so a link that got wrapped or
    // split really does reach it truncated — say which it was.
    if (payload && new RegExp(`patch=${payload}\\s+[A-Za-z0-9_-]{8}`).test(String(text || ''))) {
      decoded.errors.push('The link is wrapped or split across lines; it must be pasted as one unbroken string.');
    }
    return { ...decoded, payload };
  }
  const report = await validatePatch(decoded.patch, { ...options, shareable: true });
  const warnings = [...decoded.warnings, ...report.warnings];
  const errors = [...report.errors];
  if (options.patch && JSON.stringify(options.patch) !== JSON.stringify(decoded.patch)) {
    errors.push('The link decodes to a different patch than the .cdp file it was compared against.');
  }
  return { ok: errors.length === 0, errors, warnings, patch: decoded.patch, payload };
}
