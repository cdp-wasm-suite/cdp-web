import './dom-stub.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as engine from 'cdp-wasm';
import { GraphRunner } from '../src/core/graph.js';
import { NODE_REGISTRY, NODE_TYPES, SPATIAL_TYPES, NATIVE_NODES } from '../src/core/node-registry.js';
import { initWebmcp } from '../src/core/webmcp.js';
import { registry } from '../plugins/cdp-web/skills/build-cdp-web-patches/scripts/registry.mjs';
import { buildPatch, validatePatch, encodePatchPayload, decodePatchPayload } from '../plugins/cdp-web/skills/build-cdp-web-patches/scripts/patch-lib.mjs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const json = path => JSON.parse(read(path));
const plugin = 'plugins/cdp-web';
const skill = plugin + '/skills/build-cdp-web-patches';
for (const path of ['plugin.json', '.codex-plugin/plugin.json', '.claude-plugin/plugin.json']) {
  const manifest = json(plugin + '/' + path);
  assert.equal(manifest.name, 'cdp-web');
  assert.equal(manifest.version, json('package.json').version);
  if (manifest.interface) for (const key of ['composerIcon', 'logo']) read(plugin + '/' + manifest.interface[key]);
}
for (const path of ['.agents/plugins/marketplace.json', '.claude-plugin/marketplace.json']) {
  const { source } = json(path).plugins.find(p => p.name === 'cdp-web');
  assert.equal(source.path || source, './' + plugin);
}
for (const name of ['build-cdp-web-patches', 'drive-cdp-web']) {
  const dir = plugin + '/skills/' + name;
  assert.ok(read(dir + '/SKILL.md').startsWith('---\nname: ' + name + '\ndescription: '));
  assert.ok(read(dir + '/agents/openai.yaml').includes('$' + name));
}

// Compare to the actual deserializer so adding an app node without registering
// it fails the test. The two prototype aliases are read-only legacy formats.
const spawn = read('src/core/patcher.js').split('function spawnFromSpec(s)')[1].split('default:')[0];
const cases = [...spawn.matchAll(/case '([^']+)'/g)].map(m => m[1]).filter(t => !['faustEffect', 'faustGenerator'].includes(t));
assert.deepEqual(new Set(NODE_TYPES), new Set(cases));
assert.equal(NODE_REGISTRY.size, engine.EFFECTS.length + engine.GENERATORS.length + NATIVE_NODES.length);
assert.deepEqual(registry(engine), NODE_REGISTRY);
const cli = (...args) => execFileSync(process.execPath, [fileURLToPath(new URL(skill + '/scripts/catalog.mjs', root)), ...args],
  { cwd: root, encoding: 'utf8' });
assert.deepEqual(new Set(cli().trim().split('\n').map(s => JSON.parse(s).id)), new Set(NODE_REGISTRY.keys()));
assert.deepEqual(JSON.parse(cli('spatialConvolver')).ports.inputs.ir, ['audio']);

const build = spec => buildPatch({ kind: 'graph', name: 'Registry test', ...spec }, { catalog: engine });
const check = async patch => (await validatePatch(patch, { catalog: engine })).errors;
const src = { id: 'src', type: 'generator', generatorId: 'noise', values: { dur: 0.2 } };
const out = { id: 'out', type: 'output' };
const guide = read(skill + '/references/spatial-audio.md');
const orbit = await build(JSON.parse(guide.split('```json')[1].split('```')[0]));
assert.deepEqual(await check(orbit), []);
assert.deepEqual(decodePatchPayload(encodePatchPayload(orbit)), orbit);
const mismatch = structuredClone(orbit);
mismatch.nodes[3].spatial.order = 2;
assert.match((await check(mismatch)).join('\n'), /differs from upstream order 1/);
const invalid = structuredClone(orbit);
invalid.nodes[1].spatial.order = 11;
invalid.nodes[1].state.values.elevation = 120;
invalid.nodes[2].state.envs.order = invalid.nodes[2].state.envs.yaw;
const issues = (await check(invalid)).join('\n');
for (const problem of [/order must/, /elevation.*above/, /unknown parameter "order"/]) assert.match(issues, problem);
const nested = await build({
  nodes: [src, { type: 'subpatch', id: 'sub', sub: {
    nodes: [{ id: 'a', type: 'inlet', io: { name: 'in1', kind: 'audio' } },
      { id: 'b', type: 'effect', effectId: 'blur.blur' },
      { id: 'c', type: 'outlet', io: { name: 'out2', kind: 'audio' } }],
    edges: [['a', 'b'], ['b', 'c']],
  } }, out],
  edges: [['src', 'sub', 'out', 'in1'], ['sub', 'out', 'out2', 'in']],
});
assert.equal(nested.nodes[1].sub.nodes.length, 5);
assert.deepEqual(await check(nested), []);
nested.nodes[1].sub.edges[0].to.port = 'missing';
assert.match((await check(nested)).join('\n'), /sub: .*missing/);
const csound = await build({ nodes: [src, { id: 'c', type: 'csound', csound: { kind: 'effect', code: 'placeholder' } }, out],
  edges: [['src', 'c'], ['c', 'out']] });
assert.deepEqual(await check(csound), []);
csound.nodes[1].csound.code = '';
assert.match((await check(csound)).join('\n'), /csound.code/);

// Run real CDP and SAF offline. Only substitute reading the bundled HRIR file
// for the browser's HTTP fetch. No user audio or network access is needed.
const runner = new GraphRunner(new engine.CDP());
const previousFetch = globalThis.fetch;
document.baseURI = root.href;
globalThis.fetch = async href => {
  assert.equal(href, new URL('saf/saf-default-hrir.safhrir', root).href);
  return new Response(readFileSync(new URL(href)));
};
async function render(patch, channels) {
  assert.deepEqual(await check(patch), []);
  const nodes = new Map(patch.nodes.map(n => [n.id, n.gen
    ? { ...n, genId: n.gen.id, state: n.gen, paramPorts: [] }
    : { ...n, paramPorts: NODE_REGISTRY.get(n.type).envelopeParams.map(name => ({ name: 'param:' + name, kind: 'breakpoint' })) }]));
  const result = await runner.run({ nodes, edges: patch.edges }, 'out');
  const audio = engine.decodeAudio(result.bytes);
  assert.equal(audio.channelData.length, channels);
  for (const samples of audio.channelData) {
    assert.ok(samples.every(Number.isFinite));
    assert.ok(samples.some(x => Math.abs(x) > 1e-6));
  }
}
try {
  await render(orbit, 2);
  for (const type of ['spatialBinauralPanner', 'spatialVbap']) {
    await render(await build({ nodes: [src, { id: 'p', type }, out], edges: [['src', 'p'], ['p', 'out']] }), 2);
  }
  const room = await build({ nodes: [src, { id: 'room', type: 'spatialRoom', spatial: { irTime: 0.1 } },
    { id: 'decode', type: 'spatialHoaDecode', spatial: { layout: 'quad' } }, out],
    edges: [['src', 'room'], ['room', 'decode'], ['decode', 'out']] });
  await render(room, 4);
  const convolution = await build({ nodes: [src, { id: 'conv', type: 'spatialConvolver' }, out],
    edges: [['src', 'conv'], ['conv', 'out'], ['src', 'conv', 'out', 'ir']] });
  await render(convolution, 1);
  convolution.edges.pop();
  assert.match((await check(convolution)).join('\n'), /impulse response/);
} finally {
  globalThis.fetch = previousFetch;
}

// Invoke the real WebMCP handlers against a recording patcher.
let created;
globalThis.window = { __patchRestored: true, __patch: {
  addNode(spec) { created = spec; return { ...spec, id: 'n1' }; },
  paramDefs() { return []; },
} };
initWebmcp();
const { call, defs } = window.__webmcp;
assert.deepEqual(defs.find(d => d.name === 'add_node').inputSchema.properties.type.enum, NODE_TYPES);
for (const spec of NATIVE_NODES) {
  const result = await call('describe_effect', { id: spec.id });
  assert.ok(!result.isError, spec.id);
  assert.ok(result.content[0].text.includes(spec.label));
}
const hits = (await call('search_effects', { query: 'SAF' })).content[0].text;
for (const type of SPATIAL_TYPES) {
  assert.ok(hits.includes(type));
  assert.match((await call('describe_effect', { id: type })).content[0].text, /spatial settings/);
  assert.ok(!(await call('add_node', { type })).isError);
  assert.deepEqual(created.spatial, NODE_REGISTRY.get(type).defaults);
}
assert.ok((await call('add_node', { type: 'spatialRoom', spatial: { order: 9 } })).isError);
await call('add_node', { type: 'gather', config: { inputs: 3 } });
assert.equal(created.gather.inputs, 3);
console.log('Registry, WebMCP, plugin manifests, nested patches and SAF audio renders passed.');
