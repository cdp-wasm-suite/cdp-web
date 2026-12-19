import { registry } from './registry.mjs';
import { loadCatalog } from './_resolve.mjs';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node catalog.mjs [node-or-catalog-id ...]');
  process.exit(0);
}

try {
  const engine = await loadCatalog();
  const { EFFECTS, GENERATORS } = engine;
  const nodes = registry(engine);
  const ids = process.argv.slice(2);
  if (ids.length) {
    for (const id of ids) {
      const item = nodes.get(id);
      if (!item) { console.error(`unknown catalog id: ${id}`); process.exitCode = 1; continue; }
      console.log(JSON.stringify(item, null, 2));
    }
  } else {
    for (const { id, type, label, params, runtime } of nodes.values()) {
      if (type === 'transform' || type === 'generator') continue;
      console.log(JSON.stringify({ type, id, label, runtime, params: params.map(p => p.name) }));
    }
    for (const effect of EFFECTS) {
      console.log(JSON.stringify({ type: 'effect', id: effect.id, label: effect.label, domain: effect.domain, inputs: effect.inputs || 1, multiOut: !!effect.multiOut, bankInput: !!(effect.variadicInputs || effect.mixChain?.multiInput), params: (effect.params || []).map((p) => p.name) }));
    }
    for (const generator of GENERATORS) {
      console.log(JSON.stringify({ type: 'generator', id: generator.id, label: generator.label, params: (generator.params || []).map((p) => p.name), data: !!generator.data }));
    }
  }
} catch (error) {
  console.error('ERROR: ' + error.message);
  process.exit(1);
}
