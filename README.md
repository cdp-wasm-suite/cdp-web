# cdp-web

A retro computing themed node graph front-end for
[`cdp-wasm`](https://github.com/olilarkin/cdp-wasm) engine. Also
serves as the UI for [cdp-plugin](https://github.com/cdp-wasm-suite/cdp-plugin)
and [cdp-extension](https://github.com/cdp-wasm-suite/cdp-extension).

Based on the algorithms and documentation of the
[Composer's Desktop Project](https://www.composersdesktop.com/).

Embeds the [FAUST compiler](https://github.com/grame-cncm/faustwasm) for 
custom DSP nodes.

<img width="636" height="372" alt="cdp-web screenshot" src="https://raw.githubusercontent.com/cdp-wasm-suite/cdp-web/main/img/gem.jpg" />

## Running it locally

All runtime dependencies are committed under `vendor/`, so a bare clone can
build and run the app with no install step:

```sh
npm run build        # assembles the site into dist/pages/ from vendor/
npx serve dist/pages # or any static file server
```

### Development

`npm run serve` runs the app in place with a live dev server. It prefers
`node_modules/` and falls back to the committed `vendor/` snapshot, so it works
on a bare clone; `npm install` gets you live sibling packages instead, which
requires `../cdp-wasm` checked out alongside this repo and a GitHub Packages
read token for `@cdp-wasm-suite/cdp-sampler` (see `.npmrc`).

```sh
npm run serve # http://localhost:8000/  (pass a port: node serve.mjs 3000)
```

### SAF spatial audio

The app also has an optional, lazy-loaded SAF runtime under `saf/` for
new spatial processing nodes:

- **SAF Binaural Panner** — mono input to stereo headphone output using an
  external `.safhrir` asset. Azimuth/elevation are automatable parameters.
- **SAF VBAP Panner** — mono input to speaker feeds, using custom speaker
  layouts. Azimuth/elevation use the same `∿` breakpoint automation and
  breakpoint-input sockets as other processor parameters.
- **SAF HOA encode** — mono input to ACN HOA channels, with ACN/SN3D as the
  AmbiX-friendly default. Azimuth/elevation are automatable parameters.
- **SAF HOA rotate** — ACN HOA input to rotated HOA output. Yaw/pitch/roll use
  breakpoint automation and breakpoint-input sockets.
- **SAF HOA binaural** — ACN HOA input to stereo headphone output using an
  external `.safhrir` asset fetched only when the node renders.
- **SAF HOA decode** — ACN HOA input to speaker feeds using the lightweight SAD
  decoder.
- **SAF Room** — mono input in a shoebox room (SAF image-source model) to ACN
  HOA: room size, surface material (absorption per octave band, 125 Hz–8 kHz),
  listener position and reverb length. Source X/Y/Z are automatable; a moving
  source re-renders its early reflections along the path, with the late tail
  from its average position. Follow it with HOA binaural or HOA decode.
- **SAF Convolver** — convolves the input with an impulse response cabled into
  its second input (SAF partitioned FFT convolution). Channels match
  automatically: a mono IR on every channel, one IR per channel, mono in to an
  N-channel IR (e.g. a SAF Room output), or 4-channel true stereo.

SAF is not loaded at startup. It is imported only when one of these nodes is
rendered. The app loads the SIMD SAF module (`saf-hoa-simd.js`) unconditionally.
To opt out, use **Options ▸ SAF spatial audio**, or set
`localStorage['cdp-web-spatial']='0'`. For a hard URL-level disable, open the app
with `?spatial=0`; host shells can also set `window.CDP_DISABLE_SPATIAL_AUDIO =
true` before the app module loads.

### Waveform editor rendering

The full-screen editor draws its waveform and spectrogram with WebGL2
(`src/viz/gpu/`), falling back to the Canvas2D worker renderer
(`src/viz/waveform-worker.js`) when WebGL2 is unavailable, software-rasterised
or lost. `?wfxgpu=0` forces the fallback; so do
`localStorage['cdp-web-wfx-gpu'] = '0'` and `window.CDP_DISABLE_WFX_GPU`, the
latter for host WebViews that cannot pass a query string.

```sh
node scripts/bench-waveform.mjs    # zoom/pan frame times, GPU vs Canvas2D, dpr 1/2/3
node scripts/wfx-visual-diff.mjs   # checks the two renderers still agree
```

Both drive Chromium over a CDP pipe and need no dependencies. `?wfxbench=1`
runs the same benchmark in any browser, which is the way to get a number on a
machine that actually feels slow.

## Agent skills

The [cdp-web plugin](plugins/cdp-web/README.md) provides `build-cdp-web-patches`
for offline graph authoring and `drive-cdp-web` for live WebMCP editing. Both
cover native patch nodes including SAF, Faust, Csound and subpatches.

The app and manual read `src/core/node-registry.js`. After changing the registry
or its portable helpers, run `npm run build:skill` and `npm run docs:manual`.
Commit the generated skill files and manual together. Run `npm run test:skill`
to check the packaged plugin and offline patch tools.

## Web MCP

The app registers 20 [WebMCP](https://github.com/webmachinelearning/webmcp)
tools on `document.modelContext`, so a browser-side AI agent can co-author the
patch with you on the same live canvas: inspect the graph and the full node
catalog, add/cable/edit nodes incrementally, author and compile Faust, arrange
the canvas, load audio and render — while you watch, tweak and undo. See
`src/core/webmcp-tools.js` for the tool list.

Status: behind `chrome://flags/#enable-webmcp-testing` (Chrome 146+); a Chrome
origin trial runs from 149 (token placeholder in `index.html`); expected to
ship around Chrome 157. Standalone browser/PWA only — never registered inside
the plugin/extension WebViews.

External MCP clients can drive the same tools without native WebMCP through
the `window.__webmcp` debug surface — e.g. Claude Code with
[chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp):
`evaluate_script(async () => await window.__webmcp.call('get_patch', {}))`.
Tools only ever return patch structure and audio *metadata* (duration,
channels, sample rate) — never audio bytes.

## The npm package

`npm run bundle` assembles a self-contained embeddable build in `dist/bundle/`
(from `node_modules/` when the siblings are installed, else from the committed
`vendor/` snapshot). That directory is published as
[`@cdp-wasm-suite/cdp-web`](https://github.com/orgs/cdp-wasm-suite/packages)
on GitHub Packages by `.github/workflows/publish.yml` (on release, or run it
manually) — bump `version` in `package.json` first. The engine lives at
`vendor/` inside the package (npm strips `node_modules/` when packing) and all
runtime references are rewritten to match.

[cdp-plugin](https://github.com/cdp-wasm-suite/cdp-plugin) (via
`scripts/fetch-web-dist.sh`) and
[cdp-extension](https://github.com/cdp-wasm-suite/cdp-extension) (as a regular
npm dependency) consume this package instead of vendoring built assets.
Installing from GitHub Packages needs a token with `read:packages`, even for
public packages.

## Vendored dependencies

Each keeps its own license; none of them are covered by this repo's AGPL.

- **`cdp-wasm`** — LGPL-2.1-or-later. The `*.wasm` modules are
  compiled from CDP8, © 1983–2023 Trevor Wishart, Richard Dobson, Martin Atkins
  and Composers Desktop Project Ltd; the Emscripten loader glue is MIT and the
  JS API/catalog is MIT. See `vendor/cdp-wasm/wasm/LICENSE` (note
  that its "repository root LICENSE" reference points at the *cdp-wasm* repo,
  not this one).
- **`@cdp-wasm-suite/cdp-sampler`** — LGPL-2.1-or-later.
- **`@grame/faustwasm`** — LGPL, © GRAME-CNCM.
- **`monaco-editor`** — MIT.

## License

AGPL-3.0-or-later — see [`LICENSE`](LICENSE).

Copyright [Oliver Larkin](https://www.olilarkin.com/) 2026.

The AGPL covers this repository's own work: `index.html`, `src/`, `scripts/`,
`recipes/`, and the design assets. If you run a modified cdp-web over a network,
§13 requires you to offer your users the corresponding source of your version —
the About dialog carries the source link that satisfies this, so keep it working
and pointed at *your* fork if you publish one.

The vendored components above are separate works under their own (LGPL/MIT)
terms and are used as libraries, not merged into the AGPL'd code. They stay
independently replaceable in `vendor/`, which is what LGPL §6 / §4 requires. The
AGPL applies to the combined distribution; it does not and cannot relicense
them.

Fonts under `fonts/` and the CDP documentation that `manual.json` is generated
from carry their own terms — see `fonts/atari-st-LICENSE.txt` and
[composersdesktop.com](https://www.composersdesktop.com/).

[`EXCEPTIONS.md`](EXCEPTIONS.md) records the standing grants made on that basis.
