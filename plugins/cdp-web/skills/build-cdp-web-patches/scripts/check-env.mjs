import { nativeNodes } from './registry.mjs';
import { loadCatalog } from './_resolve.mjs';

if (Number(process.versions.node.split('.')[0]) < 18) {
  console.error(`ERROR: Node ${process.versions.node} is too old — Node >= 18 is required.`);
  process.exit(1);
}

try {
  const { lib, EFFECTS, GENERATORS } = await loadCatalog();
  console.log(`node: ${process.versions.node} (ok)`);
  console.log(`lib: cdp-wasm@${lib.version} (${lib.mode}) at ${lib.pkgDir}`);
  console.log(`catalog: ${EFFECTS.length} effects, ${GENERATORS.length} generators, ${nativeNodes.size} native nodes`);
  console.log('patch target: https://cdp-web.app');
} catch (error) {
  console.error('ERROR: ' + error.message);
  process.exit(1);
}
