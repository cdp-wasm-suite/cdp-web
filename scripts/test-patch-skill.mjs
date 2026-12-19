import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EFFECTS, ENVELOPE_PARAMS, GENERATORS } from 'cdp-wasm';
import {
  buildPatch, decodePatchPayload, encodePatchPayload, patchUrl, validatePatch,
} from '../plugins/cdp-web/skills/build-cdp-web-patches/scripts/patch-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKILL = join(ROOT, 'plugins/cdp-web/skills/build-cdp-web-patches');
const catalog = { EFFECTS, GENERATORS, ENVELOPE_PARAMS };

assert.match(execFileSync(process.execPath, [join(SKILL, 'scripts/build-patch.mjs'), '--help'], {
  cwd: ROOT, encoding: 'utf8',
}), /Usage:/);

const linear = await buildPatch({
  kind: 'linear',
  name: 'Spectral line',
  source: {
    type: 'generator', generatorId: 'wave', values: { shape: '1', freq: 220, dur: 2 },
    envs: { freq: '0 220\n2 880' },
  },
  steps: [
    { effect: 'stretch.time', values: { factor: 3 } },
    { effect: 'blur.blur', values: { windows: 40 } },
  ],
}, { catalog });
assert.deepEqual(linear.nodes.map((node) => node.type), [
  'generator', 'pvocAnalyse', 'transform', 'transform', 'pvocResynth', 'output',
]);
assert.deepEqual(linear.view, { arrange: true, fit: true });
assert.deepEqual(linear.nodes[0].gen.envs.freq, {
  vnorm: false, tnorm: false, text: '0 220\n2 880',
});
assert.equal((await validatePatch(linear, { catalog, shareable: true })).ok, true);

const preservedLayout = await buildPatch({
  kind: 'linear', name: 'Preserved layout', view: { arrange: false, fit: true },
  source: { type: 'generator', generatorId: 'noise', values: { dur: 1 } },
  steps: [],
}, { catalog });
assert.deepEqual(preservedLayout.view, { arrange: false, fit: true });

const malformedEnvelope = structuredClone(linear);
malformedEnvelope.nodes[0].gen.envs.freq = '0 220\n2 880';
const malformedEnvelopeReport = await validatePatch(malformedEnvelope, { catalog });
assert.equal(malformedEnvelopeReport.ok, false);
assert.match(malformedEnvelopeReport.errors.join('\n'), /envelope must be an object/);

const twoInput = await buildPatch({
  kind: 'two-input',
  name: 'Tone morph',
  sources: [
    { type: 'generator', generatorId: 'wave', values: { freq: 220, dur: 2 } },
    { type: 'generator', generatorId: 'noise', values: { dur: 2 } },
  ],
  effect: { effectId: 'morph.morph', values: { dur: 1, expa: 1, expf: 1 } },
}, { catalog });
assert.equal(twoInput.nodes.filter((node) => node.type === 'pvocAnalyse').length, 2);
assert.equal((await validatePatch(twoInput, { catalog })).ok, true);

const bankGraph = await buildPatch({
  kind: 'graph',
  name: 'Bank and spectral graph',
  nodes: [
    { id: 'source', type: 'generator', generatorId: 'wave', values: { freq: 220, dur: 2 } },
    { id: 'partition', type: 'effect', effectId: 'partition.wavesets', values: { pieces: 3, group: 16 } },
    { id: 'pick', type: 'pick', pick: { values: { index: 1 } } },
    { id: 'blur', type: 'effect', effectId: 'blur.blur', values: { windows: 10 } },
    { id: 'out', type: 'output' },
  ],
  edges: [['source', 'partition'], ['partition', 'pick'], ['pick', 'blur'], ['blur', 'out']],
}, { catalog });
assert.equal(bankGraph.nodes.some((node) => node.type === 'pvocAnalyse'), true);
assert.equal(bankGraph.nodes.some((node) => node.type === 'pvocResynth'), true);
assert.equal((await validatePatch(bankGraph, { catalog })).ok, true);

const faustPatch = await buildPatch({
  kind: 'graph', name: 'Faust passthrough',
  nodes: [
    { id: 'source', type: 'generator', generatorId: 'noise', values: { dur: 1 } },
    { id: 'faust', type: 'faust', faust: { kind: 'effect', code: 'process = _;', values: {}, envs: {} } },
    { id: 'out', type: 'output' },
  ],
  edges: [['source', 'faust'], ['faust', 'out']],
}, { catalog });
const faustReport = await validatePatch(faustPatch, { catalog });
assert.equal(faustReport.ok, true);
assert.match(faustReport.warnings.join('\n'), /structurally validated only/);

const invalid = structuredClone(linear);
invalid.nodes.find((node) => node.type === 'transform').state.values.factor = 1000;
const invalidReport = await validatePatch(invalid, { catalog });
assert.equal(invalidReport.ok, false);
assert.match(invalidReport.errors.join('\n'), /above/);

const payload = encodePatchPayload(bankGraph);
assert.deepEqual(decodePatchPayload(payload), bankGraph);
assert.match(patchUrl(bankGraph), /^https:\/\/cdp-web\.app\/#patch=/);

const temp = await mkdtemp(join(tmpdir(), 'cdp-patch-skill-'));
try {
  const specPath = join(temp, 'spec.json');
  const patchPath = join(temp, 'result.cdp');
  await writeFile(specPath, JSON.stringify({
    kind: 'linear', name: 'CLI patch',
    source: { type: 'generator', generatorId: 'noise', values: { dur: 1 } },
    steps: [{ effect: 'filter.bandpass', values: { freq: 1000, acuity: 0.05, gain: 1 } }],
  }));
  const output = execFileSync(process.execPath, [join(SKILL, 'scripts/build-patch.mjs'), specPath, patchPath], {
    cwd: ROOT, encoding: 'utf8',
  });
  assert.match(output, /https:\/\/cdp-web\.app\/#patch=/);
  const written = JSON.parse(await readFile(patchPath, 'utf8'));
  assert.equal((await validatePatch(written, { catalog })).ok, true);
  const url = execFileSync(process.execPath, [join(SKILL, 'scripts/patch-url.mjs'), patchPath], {
    cwd: ROOT, encoding: 'utf8',
  }).trim();
  assert.match(url, /#patch=/);

  const verify = (arg, patchArg) => execFileSync(
    process.execPath,
    [join(SKILL, 'scripts/verify-url.mjs'), arg, ...(patchArg ? ['--patch', patchArg] : [])],
    { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  assert.match(verify(url), /^OK: link opens/m);
  assert.match(verify(url, patchPath), /^OK: link opens/m);

  const good = url.slice(url.indexOf('#patch=') + 7);
  const rejects = (broken, pattern) => {
    assert.throws(() => verify(broken), (error) => {
      assert.equal(error.status, 1);
      assert.match(error.stderr, pattern);
      return true;
    }, `expected verify-url.mjs to reject: ${pattern}`);
  };
  rejects(`#patch=${good}A`, /impossible for base64/);           // the codex failure: length % 4 === 1
  rejects(`#patch=${good.slice(0, good.length - 8)}`, /truncated or corrupt/);
  rejects(`#patch=${good.slice(0, 40)}\n${good.slice(40)}`, /wrapped or split/);
  rejects(`#patch=${good.replace(/-/g, '+').replace(/_/g, '/')}`, /base64url/);
  rejects('https://cdp-web.app', /No patch= payload/);
  assert.throws(() => verify(url, specPath), /Command failed/);  // decodes, but not that patch
} finally {
  await rm(temp, { recursive: true, force: true });
}

console.log('patch skill: OK — linear, two-input, graph, validation, codec, link verification, CLI');
