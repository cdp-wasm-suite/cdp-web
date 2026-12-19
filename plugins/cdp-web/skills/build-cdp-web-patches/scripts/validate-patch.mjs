import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { validatePatch } from './patch-lib.mjs';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node validate-patch.mjs <patch.cdp> [--shareable]');
  process.exit(0);
}
const path = process.argv.find((arg, index) => index > 1 && !arg.startsWith('--'));
if (!path) {
  console.error('Usage: node validate-patch.mjs <patch.cdp> [--shareable]');
  process.exit(2);
}

try {
  const patch = JSON.parse(await readFile(resolve(path), 'utf8'));
  const report = await validatePatch(patch, { shareable: process.argv.includes('--shareable') });
  for (const warning of report.warnings) console.log('warning: ' + warning);
  if (!report.ok) {
    for (const error of report.errors) console.error('error: ' + error);
    process.exit(1);
  }
  console.log(`OK: ${patch.nodes.length} nodes, ${patch.edges.length} cables`);
} catch (error) {
  console.error('ERROR: ' + error.message);
  process.exit(1);
}
