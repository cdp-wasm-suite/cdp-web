# CDP Web agent plugin

- **build-cdp-web-patches** builds, validates and shares editable `.cdp` files. It needs Node.js 18+ and the JavaScript catalog from `cdp-wasm` (project dependency, checkout or global install). It does not need compiled engine binaries.
- **drive-cdp-web** edits and renders a patch in a running standalone cdp-web tab using Chrome DevTools MCP and the app's WebMCP tools. The embedded DAW views do not expose these tools.

These skills moved from `cdp-sound-design@cdp-wasm`. Update that plugin or remove older standalone copies to avoid duplicate skill names. Keep the engine plugin for offline audio processing. Install the web plugin separately.

## Codex

```sh
codex plugin marketplace add cdp-wasm-suite/cdp-web
codex plugin add cdp-web@cdp-web
```

## Claude Code

```text
/plugin marketplace add cdp-wasm-suite/cdp-web
/plugin install cdp-web@cdp-web
```

Start a fresh session after installation. For a local checkout, use the path to the cdp-web repository as the marketplace source. The directory also includes a portable Agent Plugins manifest. Standalone skill installs can target either folder under `skills/`.

## Development

From the repository root, run `npm run build:skill` to refresh native metadata and the standalone copy of the portable registry helpers. The engine catalog is resolved at runtime so function-valued parameter constraints survive. Run `npm run test:skill` to check the package and `npm run test:skill:browser` with Chrome or Chromium installed to exercise WebMCP and SAF rendering.

The original patch and browser skills were adapted from cdp-wasm. See [the original MIT notice](LICENSE.cdp-wasm) and the [web project's license](../../LICENSE).
