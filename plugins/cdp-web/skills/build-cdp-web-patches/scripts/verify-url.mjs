import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { verifyShareUrl } from './patch-lib.mjs';

const USAGE = 'Usage: node verify-url.mjs <share-url> [--patch patch.cdp]   (reads stdin when no URL is given)';
const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}

const positional = [];
let patchPath = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--patch') patchPath = args[++i];
  else positional.push(args[i]);
}

const readStdin = async () => {
  if (process.stdin.isTTY) return '';
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text;
};

try {
  const input = positional[0] || await readStdin();
  if (!input.trim()) {
    console.error(USAGE);
    process.exit(2);
  }
  const patch = patchPath ? JSON.parse(await readFile(resolve(patchPath), 'utf8')) : null;
  const report = await verifyShareUrl(input, patch ? { patch } : {});
  for (const warning of report.warnings) console.log('warning: ' + warning);
  if (!report.ok) {
    for (const error of report.errors) console.error('error: ' + error);
    // A decode failure is the relayed-by-hand case; anything after it is a
    // problem with the patch itself, and those errors already say so.
    if (!report.patch) console.error('This link will not open in cdp-web. Regenerate it with patch-url.mjs and copy the printed line verbatim.');
    process.exit(1);
  }
  const { nodes, edges, metadata } = report.patch;
  const name = metadata?.name ? ` "${metadata.name}"` : '';
  console.log(`OK: link opens${name} — ${nodes.length} nodes, ${(edges || []).length} cables, ${report.payload.length}-char payload`);
} catch (error) {
  console.error('ERROR: ' + error.message);
  process.exit(1);
}
