import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DEFAULT_BASE_URL, decodePatchPayload, encodePatchPayload, patchUrl, validatePatch } from './patch-lib.mjs';

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log('Usage: node patch-url.mjs <patch.cdp> [--base-url URL]');
  process.exit(0);
}
const positional = [];
let baseUrl = DEFAULT_BASE_URL;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--base-url') baseUrl = args[++i];
  else positional.push(args[i]);
}
if (!positional[0]) {
  console.error('Usage: node patch-url.mjs <patch.cdp> [--base-url URL]');
  process.exit(2);
}

try {
  const patch = JSON.parse(await readFile(resolve(positional[0]), 'utf8'));
  const report = await validatePatch(patch, { shareable: true });
  for (const warning of report.warnings) console.error('warning: ' + warning);
  if (!report.ok) throw new Error(report.errors.join('\n'));
  const payload = encodePatchPayload(patch);
  const roundTrip = decodePatchPayload(payload);
  if (JSON.stringify(roundTrip) !== JSON.stringify(patch)) throw new Error('share payload failed its round-trip check');
  console.log(patchUrl(patch, baseUrl));
} catch (error) {
  console.error('ERROR: ' + error.message);
  process.exit(1);
}
