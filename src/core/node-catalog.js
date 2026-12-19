// Portable registry operations. Also shipped with the standalone patch skill.
// Keep the installed engine's live parameter functions (minOf, maxOf, etc.).
export function createCatalog({ EFFECTS = [], GENERATORS = [], ENVELOPE_PARAMS = {} }, native) {
  const entries = [...native];
  for (const spec of EFFECTS) {
    const kind = spec.domain === 'spectral' && !spec.pipeline ? 'spectral' : 'audio';
    const inputs = { in: [kind] };
    if (spec.inputs >= 2) inputs.in2 = [kind];
    if (spec.variadicInputs || spec.mixChain?.multiInput) inputs.bank = ['bank'];
    entries.push({ ...spec, type: 'transform', runtime: 'cdp-wasm', channels: spec.input || 'effect-dependent',
      fields: ['effectId', 'state'], envelopeParams: ENVELOPE_PARAMS[spec.id] || [],
      ports: { inputs, outputs: { out: spec.multiOut ? 'bank' : kind } } });
  }
  for (const spec of GENERATORS) {
    const inputs = ['addsynth', 'addsynth_packets'].includes(spec.id) ? { analyse: ['spectral'] } : {};
    entries.push({ ...spec, type: 'generator', runtime: 'cdp-wasm', channels: spec.channels || 'generator-dependent',
      fields: ['gen'], envelopeParams: (spec.params || []).filter(p => p.env).map(p => p.name),
      ports: { inputs, outputs: { out: 'audio' } } });
  }
  return new Map(entries.map(spec => {
    const envelopeParams = spec.envelopeParams || spec.params.filter(p => p.env).map(p => p.name);
    const inputs = { ...spec.ports.inputs };
    for (const name of envelopeParams) inputs['param:' + name] = ['breakpoint'];
    return [spec.id, { ...spec, envelopeParams, ports: { ...spec.ports, inputs } }];
  }));
}

// Resolve sockets which depend on a particular instance, e.g. a nested graph.
export function nodePorts(node, catalog) {
  const id = node.type === 'transform' ? node.effectId : node.type === 'generator' ? node.gen?.id : node.type;
  const entry = catalog.get(id);
  const empty = { inputs: {}, outputs: {} };
  if (!entry || entry.type !== node.type) return empty;
  switch (node.type) {
    case 'faust': case 'csound':
      return node[node.type]?.kind === 'generator' ? { inputs: {}, outputs: { out: 'audio' } } : entry.ports;
    case 'gather': {
      const count = Math.min(64, Math.max(2, Math.round(Number(node.gather?.inputs) || 2)));
      const inputs = Object.fromEntries(Array.from({ length: count }, (_, i) => ['in' + (i + 1), ['audio']]));
      return { inputs, outputs: { out: 'bank' } };
    }
    case 'inlet': return { inputs: {}, outputs: { out: node.io?.kind || 'audio' } };
    case 'outlet': return { inputs: { in: [node.io?.kind || 'audio'] }, outputs: {} };
    case 'subpatch':
      if (Array.isArray(node.sub?.nodes)) for (const child of node.sub.nodes) {
        if (child?.type === 'inlet' && child.io?.name) empty.inputs[child.io.name] = [child.io.kind || 'audio'];
        if (child?.type === 'outlet' && child.io?.name) empty.outputs[child.io.name] = child.io.kind || 'audio';
      }
      return empty;
    default: return entry.ports;
  }
}

export function spatialSettingsFor(spec, supplied = {}) {
  if (!supplied || typeof supplied !== 'object' || Array.isArray(supplied)) throw new Error('spatial must be an object');
  const settings = { ...spec.defaults, ...supplied };
  for (const [key, value] of Object.entries(supplied)) {
    const rule = Object.hasOwn(spec.settings, key) && spec.settings[key];
    if (!rule) throw new Error('unknown spatial setting ' + key);
    if (rule.auto && value === '') continue;
    if (rule.choices) {
      if (!rule.choices.includes(value)) throw new Error(key + ' must be one of ' + rule.choices.join(', '));
    } else if (rule.text) {
      if (typeof value !== 'string' || !value.trim()) throw new Error(key + ' must be non-empty text');
    } else {
      const n = rule.auto && typeof value === 'string' && value.trim() ? Number(value) : value;
      if (!Number.isFinite(n) || (rule.integer && !Number.isInteger(n)) || n < rule.min || n > rule.max)
        throw new Error(key + ' must be ' + (rule.integer ? 'an integer ' : '') + 'in ' + rule.min + '…' + rule.max);
    }
  }
  if (spec.layouts) {
    if (settings.layout === 'custom' && !supplied.speakerText) throw new Error('custom layout needs speakerText');
    if (!supplied.speakerText) settings.speakerText = spec.layouts[settings.layout];
    const pairs = settings.speakerText.trim().split(/[\s,;]+/).filter(Boolean).map(Number);
    if (pairs.length < 4 || pairs.length % 2 || !pairs.every(Number.isFinite))
      throw new Error('speakerText needs at least two azimuth/elevation pairs');
  }
  return settings;
}
