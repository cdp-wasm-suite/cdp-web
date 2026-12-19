import { readFileSync } from 'node:fs';
import { createCatalog } from './node-catalog.mjs';

const native = JSON.parse(readFileSync(new URL('../references/node-catalog.json', import.meta.url), 'utf8'));
export const nativeNodes = new Map(native.map(spec => [spec.id, spec]));
export const nodeTypes = new Set(['transform', 'generator', ...nativeNodes.keys()]);
export const registry = engine => createCatalog(engine, native);
