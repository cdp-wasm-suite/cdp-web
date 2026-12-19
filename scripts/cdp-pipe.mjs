// Minimal Chrome DevTools Protocol client over --remote-debugging-pipe.
//
// The repo has no devDependencies and no bundler, and the benchmark it drives is
// meant to be runnable from a bare clone, so this talks to Chrome directly rather
// than pulling in Playwright or a WebSocket library. Chrome speaks CDP as
// NUL-delimited JSON on two extra file descriptors: it reads fd 3 and writes fd 4.
//
// What the pipe buys over synthesising events in the page: Input.dispatchMouseEvent
// produces TRUSTED wheel events, so the benchmark exercises the same hit-testing
// and Event Timing path a real user does, and Emulation.setDeviceMetricsOverride
// can sweep devicePixelRatio without relaunching the browser.

import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const NUL = 0;

export function findChromium() {
  if (process.env.CHROMIUM_BIN) return process.env.CHROMIUM_BIN;
  const roots = ['/opt/pw-browsers', join(process.env.HOME || '', '.cache/ms-playwright')];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const d of readdirSync(root)) {
      if (!d.startsWith('chromium-')) continue;
      const p = join(root, d, 'chrome-linux', 'chrome');
      if (existsSync(p)) return p;
    }
  }
  for (const p of [
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ]) if (existsSync(p)) return p;
  return null;
}

// Deterministic paint flags, matching demo/rig/browser.mjs: the compositor
// finishes every stage before handing a frame back, so a timing sample can't
// catch a half-drawn frame.
const BASE_FLAGS = [
  '--headless=new',
  '--no-sandbox',
  '--remote-debugging-pipe',
  '--run-all-compositor-stages-before-draw',
  '--disable-new-content-rendering-timeout',
  '--disable-checker-imaging',
  '--force-color-profile=srgb',
  '--font-render-hinting=none',
  '--hide-scrollbars',
  '--mute-audio',
  '--autoplay-policy=no-user-gesture-required',
];

export async function launch({ flags = [], deviceScaleFactor = 1, windowSize = '1600,1000' } = {}) {
  const bin = findChromium();
  if (!bin) throw new Error('no Chromium found — set CHROMIUM_BIN');
  const profile = mkdtempSync(join(tmpdir(), 'wfxbench-'));
  const proc = spawn(bin, [
    ...BASE_FLAGS,
    `--user-data-dir=${profile}`,
    `--force-device-scale-factor=${deviceScaleFactor}`,
    `--window-size=${windowSize}`,
    ...flags,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });

  const [, , , wr, rd] = proc.stdio;
  let nextId = 1;
  const waiting = new Map();
  const listeners = new Map();
  let buf = Buffer.alloc(0);
  let exited = null;

  proc.on('exit', (code) => {
    exited = code;
    for (const { reject } of waiting.values()) reject(new Error(`chromium exited (${code})`));
    waiting.clear();
  });

  rd.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    let i;
    while ((i = buf.indexOf(NUL)) !== -1) {
      const line = buf.subarray(0, i).toString('utf8');
      buf = buf.subarray(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id != null && waiting.has(msg.id)) {
        const { resolve, reject } = waiting.get(msg.id);
        waiting.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const cb of listeners.get(msg.method) || []) cb(msg.params, msg.sessionId);
      }
    }
  });

  function send(method, params = {}, sessionId) {
    if (exited != null) return Promise.reject(new Error(`chromium exited (${exited})`));
    const id = nextId++;
    const payload = JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params });
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      wr.write(payload);
      wr.write('\0');
    });
  }

  const on = (method, cb) => {
    if (!listeners.has(method)) listeners.set(method, []);
    listeners.get(method).push(cb);
  };

  // One page target, attached flat so every later call carries its sessionId.
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });

  const page = {
    send: (method, params) => send(method, params, sessionId),
    on,
    async goto(url) {
      const loaded = new Promise((ok) => {
        on('Page.loadEventFired', function once() { ok(); });
      });
      await page.send('Page.enable');
      await page.send('Page.navigate', { url });
      await loaded;
    },
    // Returns the resolved JS value. awaitPromise means an async in-page bench can
    // simply return its results object.
    async eval(expression, { awaitPromise = true, timeoutMs = 600_000 } = {}) {
      const r = await Promise.race([
        page.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }),
        new Promise((_, bad) => setTimeout(() => bad(new Error('Runtime.evaluate timed out')), timeoutMs).unref()),
      ]);
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      }
      return r.result?.value;
    },
    // A trusted wheel tick, the same event a real notch produces.
    wheel(x, y, deltaY) {
      return page.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel', x, y, deltaX: 0, deltaY, pointerType: 'mouse',
      });
    },
  };

  return {
    page,
    send,
    on,
    close() {
      try { send('Browser.close'); } catch {}
      const done = exited != null ? Promise.resolve() : new Promise((ok) => proc.on('exit', ok));
      setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 2000).unref();
      // The extra pipe fds are live handles: leave them open and node never
      // reaches an empty event loop, so the process hangs after the last await.
      return done.then(() => {
        for (const s of proc.stdio) { try { s && s.destroy && s.destroy(); } catch {} }
      });
    },
  };
}

// Boots serve.mjs and resolves once it prints its URL.
export function startServer(port = 8137) {
  const proc = spawn('node', ['serve.mjs', String(port)], {
    cwd: new URL('..', import.meta.url).pathname,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((ok, bad) => {
    const t = setTimeout(() => bad(new Error('serve.mjs did not start in 10s')), 10_000);
    proc.stdout.on('data', (d) => {
      if (String(d).includes(String(port))) {
        clearTimeout(t);
        ok({
          url: `http://localhost:${port}/`,
          stop: () => {
            proc.kill();
            // Its stdio pipes are live handles; leave them and node never exits.
            for (const s of proc.stdio) { try { s && s.destroy && s.destroy(); } catch {} }
          },
        });
      }
    });
    proc.on('exit', (c) => { clearTimeout(t); bad(new Error(`serve.mjs exited ${c}`)); });
  });
}
