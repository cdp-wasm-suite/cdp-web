// Exercise a real offline skill patch on an isolated, local cdp-web canvas.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { launch, startServer } from './cdp-pipe.mjs';
import { SPATIAL_TYPES } from '../src/core/node-registry.js';
import { buildPatch, validatePatch } from '../plugins/cdp-web/skills/build-cdp-web-patches/scripts/patch-lib.mjs';

const guide = readFileSync(new URL('../plugins/cdp-web/skills/build-cdp-web-patches/references/spatial-audio.md', import.meta.url), 'utf8');
const patch = await buildPatch(JSON.parse(guide.split('```json')[1].split('```')[0]));
const server = await startServer(8139);
let browser;
try {
  browser = await launch();
  const { page } = browser;
  await page.goto(server.url);
  await page.eval(`(async () => {
    for (let i = 0; i < 200; i++) {
      if (window.__webmcp && window.__patchRestored) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('cdp-web did not start');
  })()`);
  async function call(tool, args) {
    const res = await page.eval(`window.__webmcp.call('${tool}', ${JSON.stringify(args)})`);
    assert.ok(!res.isError, tool + ': ' + res.content[0].text);
    return res.content[0].text;
  }
  const found = await call('search_effects', { query: 'SAF' });
  for (const type of SPATIAL_TYPES) {
    assert.ok(found.includes(type), found);
    assert.match(await call('describe_effect', { id: type }), /spatial settings/);
    const added = await call('add_node', { type, spatial: type === 'spatialHoaEncode' ? { order: 2 } : {} });
    const id = added.match(/added (\w+)/)[1];
    if (type === 'spatialHoaEncode') {
      assert.match(await call('set_params', { id, params: { azimuth: 35 } }), /azimuth = 35/);
      assert.match(await call('describe_node', { id }), /"order":2/);
    }
    if (type === 'spatialConvolver') assert.match(added, /ir\(audio\)/);
  }
  await call('load_patch', { patch: JSON.stringify(patch) });
  const result = await call('render', {});
  assert.match(result, /2ch/);
  const saved = JSON.parse(await call('get_patch', { detail: 'full' }));
  assert.deepEqual(saved.nodes.map(n => n.type), patch.nodes.map(n => n.type));
  assert.deepEqual((await validatePatch(saved)).errors, []);
  console.log('WebMCP and SAF browser round trip:', result);
} finally {
  server.stop();
  await browser?.close();
}
