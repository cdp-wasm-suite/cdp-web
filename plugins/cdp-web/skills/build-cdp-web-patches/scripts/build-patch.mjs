import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { buildPatch, DEFAULT_BASE_URL, patchFileName, patchUrl, validatePatch } from './patch-lib.mjs';

function usage(out = console.error) {
  out('Usage: node build-patch.mjs <spec.json> [output.cdp] [--base-url URL]');
  out('Kinds: linear, two-input, graph. See references/patch-format-v1.md.');
}

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) { usage(console.log); process.exit(0); }
const positional = [];
let baseUrl = DEFAULT_BASE_URL;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--base-url') baseUrl = args[++i];
  else positional.push(args[i]);
}
if (!positional[0]) { usage(); process.exit(2); }

try {
  const spec = JSON.parse(await readFile(resolve(positional[0]), 'utf8'));
  const patch = await buildPatch(spec);
  const report = await validatePatch(patch, { shareable: true });
  for (const warning of report.warnings) console.error('warning: ' + warning);
  if (!report.ok) throw new Error(report.errors.join('\n'));
  const output = resolve(positional[1] || `cdp-patches/${patchFileName(patch)}`);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(patch, null, 1) + '\n');
  const url = patchUrl(patch, baseUrl);
  console.log(`patch: ${output}`);
  console.log(`nodes: ${patch.nodes.length}, cables: ${patch.edges.length}, link: ${url.length} chars`);
  console.log(url);
} catch (error) {
  console.error('ERROR: ' + error.message);
  process.exit(1);
}
