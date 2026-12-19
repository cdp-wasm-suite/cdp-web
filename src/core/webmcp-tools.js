// WebMCP tool definitions for the patcher: names, descriptions, input schemas
// and annotations only. The execute functions — which touch the DOM through
// window.__patch / window.__cdpHost — are attached in webmcp.js, keeping this
// module importable from Node so scripts/validate-webmcp-tools.mjs can check
// every definition against the budgets below without a browser.
//
// Budgets follow the WebMCP authoring guidance: short names, descriptions that
// say what the tool does AND when to reach for it, and compact line-oriented
// output (an agent pays for every token it reads back).

import { NODE_TYPES } from './node-registry.js';

export const NAME_MAX = 30;          // tool name length
export const DESC_MAX = 500;         // tool description length
export const PARAM_DESC_MAX = 150;   // per-parameter description length
export const OUTPUT_SOFT_MAX = 1500; // soft cap for a tool's text output

// The MCP-shaped result wrapper every execute returns (bridge-compatible).
export const text = (s) => ({ content: [{ type: 'text', text: s }] });

const READ = { readOnlyHint: true };
// Read tools whose output embeds user data (patch/node/file names) carry
// untrustedContentHint so an agent treats that text as data, not instructions.
const READ_UNTRUSTED = { readOnlyHint: true, untrustedContentHint: true };

const nodeId = (what) => ({ type: 'string', description: `Node id ${what} (e.g. 'n3', from get_patch)` });

export const TOOL_DEFS = [
  {
    name: 'get_patch',
    title: 'Get current patch',
    description: 'Read the patch on the cdp-web canvas: name, tempo, spectral analysis settings, every node with its parameter values, and the cables between them. Call this first to see what you and the user are looking at, and again after changes you did not make yourself. detail:\'full\' returns the raw cdp-web-patch JSON document (large) — only for saving or load_patch.',
    inputSchema: {
      type: 'object',
      properties: {
        detail: { type: 'string', enum: ['summary', 'full'], description: "'summary' (default) is a compact overview; 'full' is the raw patch JSON" },
      },
    },
    annotations: READ_UNTRUSTED,
  },
  {
    name: 'describe_node',
    title: 'Describe one node',
    description: 'Inspect one node of the current patch by id: each parameter\'s current value, default and allowed range or choices, whether an envelope or cable drives it, plus the node\'s ports and connections. Use before set_params or connect to get exact parameter and port names.',
    inputSchema: {
      type: 'object',
      properties: { id: nodeId('to describe') },
      required: ['id'],
    },
    annotations: READ_UNTRUSTED,
  },
  {
    name: 'search_effects',
    title: 'Search the effect catalog',
    description: 'Search all patch nodes including SAF spatial audio, code devices, CDP effects and generators by keyword over names, descriptions and categories. Returns ids for add_node and describe_effect. Use when choosing how to realise a sound-design idea; an empty query with a category browses that category.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: "Keywords, e.g. 'stretch grain' — all must match" },
        category: { type: 'string', description: "Restrict to one category, e.g. 'Spectral'" },
        limit: { type: 'number', description: 'Max results (default 10)' },
      },
    },
    annotations: READ,
  },
  {
    name: 'describe_effect',
    title: 'Describe a catalog effect',
    description: 'Inspect a native node type, catalog effect or generator id: what it does, every parameter with range/choices/default, whether it can take an envelope, and any free-text data it accepts. Use before add_node or before set_params on a node of that type.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: "Node, effect or generator id from search_effects, e.g. 'blur.blur' or 'wave'" } },
      required: ['id'],
    },
    annotations: READ,
  },
  {
    name: 'list_sounds',
    title: 'List available audio',
    description: 'List the audio set_source can load: the bundled demo sounds and the WAV files in the app\'s local audio store (with their keys). Use before set_source when you do not already know what to load.',
    inputSchema: { type: 'object', properties: {} },
    annotations: READ_UNTRUSTED,
  },
  {
    name: 'load_patch',
    title: 'Load or reset the whole patch',
    description: 'Replace the whole patch with a cdp-web-patch v1 JSON document (as returned by get_patch detail:\'full\'), or start a fresh default patch when called without one. This discards the current canvas (the user can Edit ▸ Undo) — prefer add_node/connect/set_params for incremental edits. Returns the new patch summary.',
    inputSchema: {
      type: 'object',
      properties: {
        patch: { type: 'string', description: 'cdp-web-patch v1 document as a JSON string; omit to reset to the default Source → Output patch' },
      },
    },
  },
  {
    name: 'add_node',
    title: 'Add a node',
    description: "Add one node to the patch: a catalog 'transform'/'generator', a 'faust' device (faustKind) or 'csound' device (csoundKind) as 'generator' or 'effect', or a native node such as SAF. Use describe_effect for settings. Inlets and outlets belong inside subpatches. The node appears unconnected — cable it with connect. Code devices wait for their initial compile. Returns the id, ports and parameters.",
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: NODE_TYPES, description: 'Kind of node to add' },
        spatial: { type: 'object', description: 'SAF static settings, e.g. {order:2,norm:1}. Use set_params for automatable values.' },
        config: { type: 'object', description: 'Native payload for raw, bp, pick, gather, sub or io, without the wrapping field. For sub use {nodes,edges}.' },
        effectId: { type: 'string', description: "Catalog effect id (type 'transform' only)" },
        genId: { type: 'string', description: "Catalog generator id (type 'generator' only)" },
        faustKind: { type: 'string', enum: ['generator', 'effect'], description: "Initial preset family for type 'faust'; required for Faust only" },
        csoundKind: { type: 'string', enum: ['generator', 'effect'], description: "Initial preset family for type 'csound'; required for Csound only" },
      },
      required: ['type'],
    },
  },
  {
    name: 'connect',
    title: 'Cable two nodes',
    description: "Cable from_node's output into to_node's input. Ports default to the out port and the first compatible input, so the two node ids usually suffice; name ports for multi-input nodes or 'param:<name>' envelope inputs. A failure explains why and how to fix a domain mismatch (e.g. insert a PVOC Analyse node).",
    inputSchema: {
      type: 'object',
      properties: {
        from_node: nodeId('whose output to take'),
        from_port: { type: 'string', description: "Output port name (default: the node's out port)" },
        to_node: nodeId('to feed into'),
        to_port: { type: 'string', description: "Input port name, e.g. 'in', 'in2', 'bank', 'param:freq' (default: first compatible input)" },
      },
      required: ['from_node', 'to_node'],
    },
  },
  {
    name: 'disconnect',
    title: 'Remove a cable',
    description: 'Remove the cable between two nodes, optionally narrowed by port names when several cables join them. An error lists the cables that do exist.',
    inputSchema: {
      type: 'object',
      properties: {
        from_node: nodeId('at the cable\'s source end'),
        from_port: { type: 'string', description: 'Output port name (optional)' },
        to_node: nodeId('at the cable\'s destination end'),
        to_port: { type: 'string', description: 'Input port name (optional)' },
      },
      required: ['from_node', 'to_node'],
    },
  },
  {
    name: 'delete_node',
    title: 'Delete a node',
    description: 'Delete one node and its cables from the patch. The user can Edit ▸ Undo. The last Output node cannot be deleted.',
    inputSchema: {
      type: 'object',
      properties: { id: nodeId('to delete') },
      required: ['id'],
    },
  },
  {
    name: 'set_params',
    title: 'Set node parameters',
    description: "Set one or more parameter values on one node — the main editing tool. Values are applied through the node's own controls, so out-of-range values are clamped and the response reports what was actually applied. Optional data sets the node's free-text data (chord notes, click times…). Fails with the valid names if a parameter does not exist, or if an envelope or cable is driving it.",
    inputSchema: {
      type: 'object',
      properties: {
        id: nodeId('to edit'),
        params: {
          type: 'object',
          description: 'Map of parameter name → value; numbers for sliders, the choice value for discrete params',
          additionalProperties: { type: ['number', 'string'] },
        },
        data: { type: 'string', description: "Free-text data for nodes that take it (e.g. a Chord generator's notes)" },
      },
      required: ['id'],
    },
  },
  {
    name: 'get_faust',
    title: 'Get Faust source and presets',
    description: "Inspect Faust devices. With a node id, returns its exact editable Faust source and the preset ids valid for that device's generator/effect family. Without an id, lists every Faust node and its presets. Use before replacing code or loading a preset with set_faust.",
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Faust node id; omit to list all Faust nodes and preset ids' } },
    },
    annotations: READ_UNTRUSTED,
  },
  {
    name: 'set_faust',
    title: 'Edit or compile Faust',
    description: "Edit a Faust node: replace its complete source with code, load a built-in preset by id, and/or compile the current source. code and preset are mutually exclusive. Edits are left uncompiled unless compile:true, so source can be staged and compiled separately; compile errors are returned without losing the source.",
    inputSchema: {
      type: 'object',
      properties: {
        id: nodeId('to edit or compile'),
        code: { type: 'string', description: 'Complete replacement Faust source; mutually exclusive with preset' },
        preset: { type: 'string', description: 'Built-in preset id from get_faust; mutually exclusive with code' },
        compile: { type: 'boolean', description: 'Compile after editing, or compile the current source by itself (default false)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'get_csound',
    title: 'Get Csound source and presets',
    description: "Inspect Csound devices. With a node id, returns its exact editable Csound source (.csd) and the preset ids valid for that device's generator/effect family. Without an id, lists every Csound node and its presets. Use before replacing code or loading a preset with set_csound.",
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Csound node id; omit to list all Csound nodes and preset ids' } },
    },
    annotations: READ_UNTRUSTED,
  },
  {
    name: 'set_csound',
    title: 'Edit or compile Csound',
    description: "Edit a Csound node: replace its complete .csd source with code, load a built-in preset by id, and/or compile. Conventions: chn_k \"name\", 1, 2, default, min, max declares an automatable param (read with chnget); $DUR is the render length; in/ins read input cable 1, \"in2.wav\"… are further cables; nchnls sets output channels. Edits stay uncompiled unless compile:true.",
    inputSchema: {
      type: 'object',
      properties: {
        id: nodeId('to edit or compile'),
        code: { type: 'string', description: 'Complete replacement Csound source (.csd or bare orchestra); mutually exclusive with preset' },
        preset: { type: 'string', description: 'Built-in preset id from get_csound; mutually exclusive with code' },
        compile: { type: 'boolean', description: 'Compile after editing, or compile the current source by itself (default false)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'set_source',
    title: 'Load audio into a Source',
    description: "Load audio into a Source node: a demo sound name from list_sounds (e.g. 'marimba'), a stored WAV key, or a WAV file URL to fetch (its server must allow CORS). Targets the first empty Source node unless node names one. Returns the loaded audio's duration, channels and sample rate.",
    inputSchema: {
      type: 'object',
      properties: {
        sound: { type: 'string', description: 'Demo sound name, stored WAV key, or WAV URL' },
        node: { type: 'string', description: 'Source node id to load into (default: first empty Source)' },
      },
      required: ['sound'],
    },
  },
  {
    name: 'render',
    title: 'Render the patch',
    description: "Run the patch through its Output node and report the rendered result's duration, channels and sample rate (never the audio bytes — the sound lives in the app). Set play:true to also start playback so the user hears it too. Waits for the CDP engine if it is still loading; fails if nothing feeds the Output node.",
    inputSchema: {
      type: 'object',
      properties: {
        play: { type: 'boolean', description: 'Start playback of the result in the app (default false)' },
      },
    },
  },
  {
    name: 'undo',
    title: 'Undo / redo',
    description: 'Step the patch edit history: undo the most recent change, or redo one with redo:true. Returns the new patch summary and history position. Use after an edit that made things worse, or when the user asks to go back.',
    inputSchema: {
      type: 'object',
      properties: {
        redo: { type: 'boolean', description: 'Redo instead of undo (default false)' },
      },
    },
  },
  {
    name: 'set_spectral',
    title: 'Set spectral analysis',
    description: "Set the patch's PVOC analysis settings — used by every PVOC Analyse node and every analysis a process makes internally, and saved with the patch. More points give finer frequency and coarser time resolution (good for low, dense or sustained sounds); fewer points, or a higher overlap, follow fast changes better. Marks every result stale. Omit a field to keep it; get_patch shows the current values when they are not the defaults (1024 points, overlap 3).",
    inputSchema: {
      type: 'object',
      properties: {
        points: { type: 'number', description: 'Analysis points: a power of two from 2 to 8192 (default 1024). Channel width is sample rate / points.' },
        overlap: { type: 'number', description: 'Window overlap factor, 1 to 4 (default 3). Higher = shorter windows, more of them.' },
      },
    },
  },
  {
    name: 'arrange',
    title: 'Arrange nodes',
    description: "Lay the canvas out as a tidy left-to-right graph and scroll it into view — the same clean-up as Edit ▸ Arrange nodes (⌘/Ctrl+L). Nodes added by add_node cascade into an overlapping pile in the corner, so call this after building or reshaping a patch: the human is looking at the same canvas. Cosmetic only — moves node windows, never changes nodes, cables or audio.",
    inputSchema: { type: 'object', properties: {} },
  },
];
