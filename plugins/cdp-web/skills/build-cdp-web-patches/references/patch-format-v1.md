# CDP Web patch authoring reference

Use this reference for `build-patch.mjs` authoring specs and native `.cdp` v1 documents.

## Contents

- Authoring modes
- Sources and generators
- Graph nodes
- Connections and ports
- Spectral adapters
- Native document shape
- Share-link and audio rules

## Authoring modes

### Linear

Use one Source and zero or more single-input effects:

```json
{
  "kind": "linear",
  "metadata": { "name": "Blurred marimba", "description": "Long spectral wash" },
  "tempo": 120,
  "source": { "type": "url", "url": "https://host.example/marimba.wav", "name": "marimba.wav" },
  "steps": [
    { "effectId": "blur.blur", "values": { "windows": 30 } },
    { "effectId": "stretch.time", "values": { "factor": 4 } }
  ]
}
```

Do not put two-input, bank-input, or multi-output effects in a linear spec.

### Two-input

Provide exactly two Sources and one effect with `inputs: 2`:

```json
{
  "kind": "two-input",
  "name": "Speech to horn",
  "sources": [
    { "type": "url", "url": "https://host.example/speech.wav" },
    { "type": "url", "url": "https://host.example/horn.wav" }
  ],
  "effect": { "effectId": "morph.morph", "values": { "dur": 1, "expa": 1, "expf": 1 } }
}
```

The first Source connects to `in`; the second connects to `in2`.

### Graph

Use logical node shorthands and edges. Omit positions to receive a basic horizontal layout:

```json
{
  "kind": "graph",
  "name": "Layered tones",
  "nodes": [
    { "id": "low", "type": "generator", "generatorId": "wave", "values": { "freq": 220, "dur": 2 } },
    { "id": "high", "type": "generator", "generatorId": "wave", "values": { "freq": 330, "dur": 2 } },
    { "id": "out", "type": "output" }
  ],
  "edges": [
    ["low", "out"],
    ["high", "out"]
  ]
}
```

Set `"autoAdaptSpectral": false` only when supplying PVOC nodes explicitly.

Generated patches request cdp-web's measured auto-layout and zoom-to-fit by default. This avoids overlap because only cdp-web knows the rendered dimensions of each window. Override the one-shot opening behaviour when preserving a deliberate graph layout:

```json
{ "view": { "arrange": false, "fit": true } }
```

Set `"view": false` to omit the hint entirely. cdp-web consumes the hint when loading and does not retain it in later saves.

## Sources and generators

Use one of these Source forms:

```json
{ "type": "url", "url": "https://host.example/sound.wav", "name": "sound.wav" }
{ "type": "file", "name": "sound.wav" }
{ "type": "generator", "generatorId": "noise", "values": { "dur": 3 } }
{ "type": "tone", "freq": 440, "dur": 2 }
{ "type": "pulses", "freq": 4, "dur": 2 }
```

`tone` and `pulses` are legacy self-regenerating test sources (the serialized kind must be exactly `tone` or `pulses` — cdp-web opens a `pulse` Source silent; the builder normalizes it). Prefer generators for anything musical.

File Sources are placeholders in shared links: local audio bytes are not encoded (cdp-web stores a local `source.audioKey` so the sound survives reload on the same machine, but it never travels in a link). Prefer URL Sources or generators for a playable link.

Generator fields are `generatorId`, `values`, `envs`, optional `data`, and optional `analyse`. Query `catalog.mjs <generatorId>` before populating them.

Each `envs` entry can use CDP breakpoint text as an authoring shorthand. Bare text means real seconds and real parameter values; the builder converts it to cdp-web's native envelope object:

```json
{
  "type": "generator",
  "generatorId": "wave",
  "values": { "freq": 20, "dur": 10 },
  "envs": { "freq": "0 20\n10 8000" }
}
```

Use the object form when either axis is normalised or timed in beats:

```json
{ "freq": { "vnorm": false, "tnorm": true, "text": "0 20\n1 8000" } }
```

Native `.cdp` documents always store envelope objects shaped as `{ "vnorm": boolean, "tnorm": boolean, "tunit": "beat"?, "text": string }`; a bare string is not valid native cdp-web state.

## Graph nodes

Use these shorthand forms:

```json
{ "id": "fx", "type": "effect", "effectId": "blur.blur", "values": { "windows": 20 }, "envs": {} }
{ "id": "bp", "type": "breakpoint", "bp": { "tnorm": true, "vnorm": true, "text": "0 0\n0.5 1\n1 0" } }
{ "id": "pick", "type": "pick", "pick": { "values": { "index": 1 } } }
{ "id": "gather", "type": "gather", "gather": { "inputs": 3 } }
{ "id": "raw", "type": "rawTransform", "raw": { "program": "modify", "args": "speed 1 $IN $OUT 2", "data": "" } }
{ "id": "faust", "type": "faust", "faust": { "kind": "effect", "code": "process = _;", "values": {}, "envs": {} } }
{ "id": "out", "type": "output" }
```

Faust is not a `cdp-wasm` execution feature. A Faust node in this format is configuration for cdp-web, whose separate `@grame/faustwasm` dependency compiles it in the browser. The bundled validator checks only its serialized shape and graph ports; it does not parse, compile, render, or verify the Faust program. Open the patch in cdp-web before claiming that Faust DSP works.

Native `source`, `generator`, and `transform` nodes may also be supplied in the exact serialized shapes described below. Use `name` on any node to set its window title. Use numeric `x` and `y` to control layout.

## Other native nodes

- Use the exact type names returned by `catalog.mjs`. For SAF see [Spatial audio](spatial-audio.md).
- Csound follows the Faust shape with type and payload key `csound`. Include the device kind, complete CSD source in `code`, values and envelopes. Compile in cdp-web.
- A `subpatch` has `sub: {nodes, edges}` with the same graph shorthand inside. Give each child inlet or outlet an `io` object such as `{"name":"in1","kind":"audio"}` or `{"name":"out1","kind":"audio"}`. The parent exposes those names. Inside, connect from the inlet's `out` to the outlet's `in`. Only the top level needs an Output. Other socket kinds are spectral, bank and breakpoint.

## Connections and ports

Use any of these equivalent edge forms:

```json
["source", "effect"]
["source", "effect", "out", "in2"]
{ "from": "source", "to": "effect", "toPort": "in2" }
{ "from": { "node": "source", "port": "out" }, "to": { "node": "effect", "port": "in2" } }
```

Ports by node type:

| Node | Inputs | Output |
| --- | --- | --- |
| Source | none | `out` audio |
| Generator | `param:<name>` breakpoint for each envelope-capable param; `analyse` spectral on `addsynth`/`addsynth_packets` | `out` audio |
| Effect | `in`, sometimes `in2`, `bank`, `param:<name>` | `out` audio, spectral, or bank |
| Raw process | `in`, `in2` audio (`$IN`/`$IN2`, `$ANA`/`$ANA2` in args) | `out` audio |
| Faust or Csound | `in`, `in2`… per the DSP's declared source count; `param:<slider>` breakpoint per compiled slider | `out` audio |
| PVOC Analyse | `in` audio | `out` spectral |
| PVOC Resynthesise | `in` spectral | `out` audio |
| Breakpoint | none | `out` breakpoint |
| Gather | `in1` … `inN` audio (2–64) | `out` bank |
| Pick | `in` bank | `out` audio |
| Output | `in` audio or bank | none |

Code device ports beyond `in` exist only once cdp-web compiles the DSP; the bundled validator accepts them with a warning rather than confirming them.

Multiple audio cables may feed the same audio input anywhere in the graph — cdp-web mixes them at unity gain (feeding one Output is the common case). Use Gather when an effect needs a bank, such as `rejoin.rejoin` or `multimix.spread`. Cable a multi-output effect directly to Output to expose its whole result bank, or through Pick (`index` 1–64) to process one item.

## Spectral adapters

cdp-web models spectral data explicitly:

```text
audio -> PVOC Analyse -> spectral effect(s) -> PVOC Resynthesise -> audio
```

The builders insert these adapters around catalog entries whose `domain` is `spectral` and which do not declare a built-in `pipeline`. Graph mode inserts an adapter on each audio/spectral boundary. Do not wrap pipeline effects manually.

## Native document shape

A `.cdp` file is plain JSON:

```json
{
  "app": "cdp-web-patch",
  "v": 1,
  "view": { "arrange": true, "fit": true },
  "metadata": { "name": "Patch name", "description": "Optional", "category": "Optional" },
  "tempo": 120,
  "sampler": false,
  "nodes": [],
  "edges": []
}
```

`sampler: true` opens the patch with cdp-web's keyboard dock visible. The serialized type names for the PVOC adapters are `pvocAnalyse` and `pvocResynth`. cdp-web additionally writes per-node UI state (`shaded`, `*.stale`, `source.audioKey`, embedded `wavB64`) when saving — preserve unknown fields when editing a `.cdp` the app produced.

Important serialized nodes include:

```json
{ "id": "src", "type": "source", "x": 40, "y": 150, "source": { "kind": "url", "url": "https://host.example/a.wav", "name": "a.wav" } }
{ "id": "gen", "type": "generator", "x": 40, "y": 150, "gen": { "id": "wave", "values": {}, "envs": {}, "data": null } }
{ "id": "fx", "type": "transform", "x": 260, "y": 150, "effectId": "blur.blur", "state": { "values": {}, "envs": {} } }
```

Keep IDs unique and graphs acyclic. Use only catalog parameter names. Set `unlocked: true` inside `state` or `gen` only when intentionally using values outside curated UI ranges.

## Share-link and audio rules

Encode a patch as raw DEFLATE of compact JSON, then base64url, under the `patch` fragment:

```text
https://cdp-web.app#patch=<payload>
```

Use `patch-url.mjs` rather than reproducing the codec. The fragment does not reach the server. cdp-web removes it after loading the patch into the session.

The payload is one unbroken base64url string using `-` and `_` with no padding. It carries no redundancy: cdp-web's `atob()` rejects any length that is not a multiple of 4 once padded, and DEFLATE turns a single altered character into a corrupt stream, so a payload that is nearly right decodes to nothing. Reproduce a link only by copying it byte for byte, and check any link that has passed through a message or a summary with `verify-url.mjs` before treating it as usable.

URL Sources are fetched by the browser. Require HTTP(S), prefer absolute HTTPS, and ensure the audio host returns a permissive `Access-Control-Allow-Origin` response. Do not assume that a URL fetchable from Node is browser-CORS compatible.

Relative URLs resolve against the deployed app; the bundled sounds are `audio/marimba.wav`, `audio/horn.wav`, `audio/speech.wav`, and `audio/frog.wav` (all mono 44.1 kHz) — the same ones cdp-web's built-in recipes use.

cdp-web can also render a share link as a QR code; past roughly 2.9 KB of URL no QR code can hold it, so keep patches lean when the user wants scannable sharing (links themselves keep working far beyond that).
