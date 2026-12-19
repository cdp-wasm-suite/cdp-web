// Locate cdp-wasm from the user's working directory. Keep this copy local to
// the skill so direct skill installations do not depend on its sibling skill.

import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PKG_NAME = 'cdp-wasm';

function* globalRoots() {
  const binDir = dirname(process.execPath);
  yield process.platform === 'win32'
    ? join(binDir, 'node_modules')
    : join(binDir, '..', 'lib', 'node_modules');
  try {
    const out = execFileSync('npm', ['root', '-g'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000,
    }).trim();
    if (out) yield out;
  } catch { /* the derived root was the best available answer */ }
}

export function resolveLib(cwd = process.cwd()) {
  let indexPath = null;
  let isGlobal = false;
  try {
    indexPath = createRequire(join(cwd, '__resolve__.js')).resolve(PKG_NAME);
  } catch { /* try a checkout or global install below */ }

  if (!indexPath) {
    for (let dir = cwd; ; dir = dirname(dir)) {
      const pj = join(dir, 'package.json');
      if (existsSync(pj)) {
        try {
          if (JSON.parse(readFileSync(pj, 'utf8')).name === PKG_NAME) {
            indexPath = join(dir, 'src', 'index.js');
            break;
          }
        } catch { /* keep walking */ }
      }
      if (dirname(dir) === dir) break;
    }
  }

  if (!indexPath) {
    for (const root of globalRoots()) {
      const candidate = join(root, PKG_NAME, 'src', 'index.js');
      if (existsSync(candidate)) { indexPath = candidate; isGlobal = true; break; }
    }
  }
  if (!indexPath || !existsSync(indexPath)) return null;

  const pkgDir = dirname(dirname(indexPath));
  let version = 'unknown';
  try { version = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')).version; } catch {}
  return {
    pkgDir,
    indexPath,
    indexUrl: pathToFileURL(indexPath).href,
    mode: isGlobal ? 'npm-global'
      : pkgDir.split(sep).includes('node_modules') ? 'npm-package' : 'repo-checkout',
    version,
  };
}

export async function loadCatalog(cwd = process.cwd()) {
  const lib = resolveLib(cwd);
  if (!lib) {
    throw new Error(
      `cdp-wasm not found from ${cwd}. Install it with \`npm install cdp-wasm\` `
      + 'or `npm install -g cdp-wasm`, or work inside a cdp-wasm checkout.',
    );
  }
  const api = await import(lib.indexUrl);
  return { lib, EFFECTS: api.EFFECTS, GENERATORS: api.GENERATORS, ENVELOPE_PARAMS: api.ENVELOPE_PARAMS || {} };
}
