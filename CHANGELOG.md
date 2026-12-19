# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.7.2] - 2026-12-19

### Added
- **CDP Web agent plugin** for Codex and Claude Code. The
  `build-cdp-web-patches` and `drive-cdp-web` skills have moved from the
  cdp-wasm plugin. Install the cdp-web plugin to build and share editable
  patches or control the live canvas.
- **WebMCP and the offline patch builder** now share a node registry with
  the app and manual. Agents can discover all eight SAF spatial nodes,
  configure them and wire their ports. The builder also validates nested
  subpatches and Csound device structure.
- **Normalise** button on Source windows: scales the sound so its loudest peak
  reaches 0 dBFS, with the same gain on every channel. Undoable. A URL source
  becomes a local one, since its audio no longer matches the address.

## [0.7.1] - 2026-12-10

### Added
- **File ▸ New recording…** records from a microphone or any other audio input
  into a new Source. The dialog has an input picker, mono/stereo, a peak level
  meter with clip light, a live waveform while recording, and Play/Loop to
  audition the take before Create source. Audio is captured as uncompressed PCM
  at the session sample rate where the browser allows it (otherwise at the
  device rate, which the Source's ⓘ readout offers to resample). Takes are
  capped at 5 minutes. Listed only where the browser allows microphone access.

## [0.7.0] - 2026-12-02

### Added
- **Csound devices.** A Csound generator (in Generate) and a Csound effect (in
  Process) run Csound 7 in the browser and render your code to a sound file in
  the patch, with the same cables, breakpoints and rendering as the CDP and
  Faust nodes. `chn_k` channels become parameter rows with envelopes,
  `;@note` lines play MIDI phrases, effects can take several inputs, and
  compile errors mark their line in the editor. Drop a `.csd` or `.orc` onto
  the desktop to open it as a device. The Presets menu adds ported CsoundQt
  examples, and parameter rows fold into sections from `; @group` lines (and
  Faust groups). The engine loads only when a Csound node is first used. See
  the new Csound manual page.
- **Spatial audio (SAF).** A new Spatial Audio Framework section in the Process
  menu, built on Leo McCormack's SAF: binaural panning, VBAP loudspeaker
  panning, ambisonic (HOA) encode, rotate, binaural and loudspeaker decode, a
  shoebox room simulator (SAF Room) and a partitioned convolver (SAF Convolver)
  whose impulse response is cabled into a second input. Directions and room
  source positions are ordinary automatable parameters. SAF loads only when a
  SAF node first renders; Options ▸ SAF spatial audio hides the nodes. See the
  new Spatial audio manual page.
- **Sub-patchers: a network of windows packed into one window.** Edit ▸
  Encapsulate (⌘G) puts the selected windows inside a new Sub-patcher, and the
  cables that crossed the selection's edge run through its sockets. Edit ▸
  De-encapsulate (⌘⇧G) takes it apart again. The windows move in as they are,
  so rendered previews and compiled Faust / Csound devices survive the trip.
  Double-click a Sub-patcher (its window shows a picture of what's inside) to
  edit inside it; a breadcrumb at the top left (or Esc) goes back up, and sub-patchers
  nest. Inlet and Outlet windows inside carry audio, spectral, bank or
  breakpoint signals and become the Sub-patcher's sockets. Sub-patchers save
  nested in `.cdp` files and share links (still format v1; older builds skip
  them), and undo and redo keep you on the level you were editing. At run time
  the patch is still one flat graph, so a sub-patcher renders exactly what the
  same windows render on the main patch.

### Fixed
- **Cables into a Faust or Csound device's extra inputs and parameter sockets
  no longer vanish when a patch is reopened.** Those sockets only appear once
  the device's code has compiled, and the cables used to be laid before that.
  They now wait for the compile.
- **Undo no longer loses the redo history in a patch with a stored Source.**
  While a Source's audio was still coming back from the browser's store, its
  file name was missing from the patch, so the state after an undo looked like
  a new edit.

## [0.6.0] - 2026-11-28

### Changed
- **The engine is now cdp-wasm 0.8.0** (from 0.6.0). It adds the configurable
  pvoc analysis settings behind the new Spectral analysis menu and the
  `synfilt` generators, and fixes `grainex extend` hanging on a single-grain
  region and several catalog ranges that let in-range values write empty
  output. See the engine release notes for 0.7.0 and 0.8.0.

### Added
- **Options ▸ Spectral analysis: the PVOC analysis settings are now adjustable.**
  Every analysis in a patch used to be made at CDP's defaults — 1024 analysis
  points, overlap 3 — with no way to trade frequency resolution against time
  resolution for the material in hand. The new submenu sets the number of
  analysis points (64 to 8192) and the window overlap (1 to 4). It is one setting
  for the whole patch, used by every PVOC Analyse node (which shows it), the
  Raw process node's `$ANA`/`$ANA2` files and the internal analysis of the
  pitch tools, so two spectral inputs to a morph or vocode always match. It is
  saved in `.cdp` files and share links and is part of undo; patches without
  it load at the defaults and render exactly as before. Agents can read it in
  `get_patch` and change it with the new `set_spectral` WebMCP tool.

- **A Source window is titled after the file it holds.** Loading a sound
  changes the title from "Source" to the file's name, so a collapsed Source —
  or one of several — says which sound it is. A name you give the window
  yourself (right-click the title bar) still takes precedence and is the only
  one saved as the window's name; a long file name is cut short in the title
  with the full name in a tooltip.

- **Full-screen envelope editor** (View ▸ Envelope editor…, or the **⤢** button
  on any breakpoint graph): every envelope in the patch, listed down the side and
  drawn over a waveform of your choosing. The time axis is real seconds of that
  backdrop and each envelope is placed on it exactly as it renders — a normalised
  curve stretched over the sound's duration, a seconds curve at its true times, a
  beat curve through the project tempo — so a filter sweep can be drawn straight
  onto the transient it should follow, instead of guessed at in a 120px box. One
  envelope is active (bold, draggable, owning the value axis) with the rest ghosted
  for reference; the same drag / double-click / right-click editing, axis toggles
  and beat-grid snapping as the inline graph, plus zoom, pan, and playback with a
  moving playhead. Edits are live — the node window behind it updates as you draw.
  **⇩ Extract** lifts the backdrop sound's own amplitude contour into the active
  envelope (CDP `envel extract`), in real seconds — so one sound's dynamics can
  shape another's, or you can start from the material instead of a blank grid.
  **♪ Pitch** does the same with the backdrop's pitch contour in Hz (CDP
  `repitch getpitch`), stored as real values for a frequency-unit target.
  **⤳ Warp** reshapes the active envelope in place with the transforms of CDP's
  `envel replot` — normalise, reverse, invert, gate, ducked, exaggerate, limit
  and more — so an extracted amplitude contour can be inverted or ducked into a
  sidechain shape. They run natively in JS (`src/data/bpf-warp.js`, checked
  mode-by-mode against `envel replot` by `npm test`'s bpf-warp suite), so they
  work on real-valued envelopes too, pivoting through the parameter's range;
  parameterised modes live-preview on the stage while their dialog is open.
  **Play renders and auditions the processed Output** with the current envelopes
  (re-rendering only when they've changed) — so tweaking an envelope and pressing
  play hears the modified output, not just the raw input. The stage keeps showing
  whichever backdrop you chose; pick an Output in the dropdown to see the result
  too — the shown backdrop refreshes after each render. A **✏ Draw** tool draws the active
  envelope freehand — drag across the stage to pencil the curve, replacing only
  the swept time span; the stroke is smoothed and simplified so a fast or shaky
  drag gives a clean curve rather than a spiky one.
- **Adjustable value-axis views on the breakpoint editors** — display only, the
  stored points never change. CDP frequency envelopes often occupy a sliver of a
  huge parameter range (a 110–880 Hz harmonic series over a 20–20k cutoff),
  which the fixed full-range linear view crushed into a near-flat line. The
  full-screen editor gains **y lin / y LOG** (a logarithmic value axis — equal
  space per octave, a piano-roll view for pitch data, with 1–2–5 tick labels)
  and a **y full ▾** menu choosing what the axis spans: the parameter's full
  range, a fit to the envelope's data, or a typed custom min–max. Each envelope
  remembers its view while the patch is open. The inline graph gains the same
  two as compact **fit** and **log** toggles.
- **Hold Alt to draw.** In the full-screen editor an Alt-drag starting on empty
  stage draws the active envelope freehand without toggling ✏ Draw mode —
  sketch a section, release, and you're straight back to point-editing. Alt on
  a handle keeps its existing meaning (drag without beat-grid snap). The stage
  cursor becomes a pencil whenever a drag would draw — in ✏ Draw mode, and
  while Alt is down.
- **Marquee selection in the full-screen envelope editor.** Drag on empty stage
  to rubber-band a group of the active envelope's points (Shift extends);
  dragging any selected handle moves the whole group, clamped so it can't cross
  unselected neighbours or leave the axis — and on a log axis a vertical drag
  transposes the group rather than offsetting it. **Delete** removes the
  selected points, **Escape** deselects before it closes.

- **Two recipes for the new filtered-noise generators** (File ▸ Recipes ▸
  Synthesis), built on CDP `synfilt`, which arrived with cdp-wasm 0.8.0 and is
  under Generate as **Filtered noise (pitch line)** and **Filtered noise
  (chord)**. **Whistled noise melody** plays a tune on filtered noise, with a Q
  envelope that turns breath into a whistle. **Noise choir** is a four-voice
  stereo chord progression into a reverb.

### Fixed
- **Switching a parameter's envelope off no longer throws the envelope away.**
  The **∿** button toggles a parameter between its slider value and its
  breakpoint envelope, but it reads as "close the editor" — and switching it
  off deleted the curve, so opening it again showed a fresh flat two-point
  envelope in place of the edits. The envelope is now kept while it is off
  (saved with the patch, and never used for rendering) and comes back, table
  and graph alike, when ∿ is switched on again. To discard an envelope for
  good, use **Preset ▾ ▸ Clear envelope** in its editor.
- **Envelopes on the filtered-noise generators now span the whole sound.** A
  generator without a Duration setting was assumed to be 2 seconds long, so a
  0–1 envelope on synfilt's Q, whose length comes from the last time in its
  pitch line or chord data, was squeezed into the first 2 seconds. That length
  is now read from the data, both when rendering and on the envelope's time
  axis. The envelope editor also now follows a generator's Duration as it
  changes, and redraws when it does, instead of keeping the length it had when
  the window was opened. The full-screen envelope editor places a generator's
  0–1 envelope over that same length, rather than over the rendered sound,
  which for synfilt runs on past the data while the filters ring out.
- **An agent setting a node's data no longer overwrites an open envelope.** The
  `set_params` tool's `data` went into the window's first text box, and on a
  generator with an envelope open that is the envelope's breakpoint table, not
  the data box. It now always targets the data box.
- **A long file name no longer runs out of the Source window.** The name under
  the waveform was laid out on one unbreakable line, so a name without spaces
  (underscores, a long timestamp) spilled past the window's edge. It now
  breaks anywhere and stops at two lines, with the full name in a tooltip.

## [0.5.5] - 2026-11-28

### Changed
- **The engine is now cdp-wasm 0.6.0** (from 0.5.3), which fixes two things that
  reach the browser directly. Renders no longer die in recent Chrome: on V8
  ~150+ a grown WASM heap is exposed as a resizable `ArrayBuffer`, which
  `TextDecoder.decode()` refuses, so any program printing a stdout line longer
  than 16 bytes — brassage's progress output, for one — threw once the heap had
  grown. And an effect whose parameters make CDP write a header-only WAV now
  fails instead of reporting a successful render of nothing.
- **The full-screen waveform/spectrum editor now renders on the GPU.** Zooming
  and panning were slow on high-DPI screens — worst on Windows — for a
  structural reason: the spectrogram was drawn one device pixel at a time in
  JavaScript, so its cost scaled with the square of the device pixel ratio (at
  dpr 2 on a 4K panel, ~15 million iterations and a ~59 MB buffer fill for every
  frame), and each of those frames then crossed the worker boundary as a
  full-resolution image. The waveform and spectrogram lanes are now drawn by a
  WebGL2 fragment shader from data that was already cached and does not change
  as you zoom (the min/max peak pyramid and the STFT magnitudes), so a zoom or
  pan frame costs a handful of uniforms instead of a full repaint, and the cost
  no longer grows with the display's pixel ratio. The one visible consequence is
  an improvement: the zoom preview is now the real thing, rather than the
  previous frame stretched to fit. Otherwise the picture is deliberately
  identical — the shaders are ports of the same maths, fed the same
  frequency-axis table and the same ordered-dither matrix on the same column
  grid, and `scripts/wfx-visual-diff.mjs` checks the two renderers against each
  other. Measured per-frame script work, which is the part that does not depend
  on the graphics card: 51.9 ms → 0.4 ms at dpr 1, 147.4 ms → 0.4 ms at dpr 2
  and 263.1 ms → 0.3 ms at dpr 3 (1600×900 CSS stage). Only the first of each
  pair grows with the pixel ratio.
- **Interaction paints are coalesced to one per animation frame.** A wheel burst
  or a drag used to run a full repaint per event, on both threads.
- The 3-D waterfall is unchanged and still renders in the worker: it is a few
  thousand vectors, and was never the bottleneck.

### Added
- **Full Faust control through WebMCP.** `add_node` now creates Faust generator
  or effect devices; the new `get_faust` tool returns their exact source and
  valid preset ids; and `set_faust` replaces source, loads presets, or triggers
  compilation. Programmatic compilation uses the same visible editor/error and
  dynamic-port rebuild paths as the UI, and waits safely for the automatic
  initial compile. The WebMCP validation now pins these capabilities and the
  existing `arrange` tool so none can silently disappear from registration.
- **A 15th WebMCP tool, `arrange`.** Nodes added by `add_node` cascade into an
  overlapping pile in the corner, which matters here in a way it wouldn't for a
  headless API: the human is watching the same canvas the agent is building on.
  `arrange` runs the same clean-up as Edit ▸ Arrange nodes (⌘/Ctrl+L) — tidy
  left-to-right layout, scrolled into view — so an agent can call it after
  building or reshaping a patch. Cosmetic only: it moves node windows and never
  touches nodes, cables or audio.
- `scripts/bench-waveform.mjs` — headless zoom/pan benchmark across device pixel
  ratios, GPU vs CPU, with no dependencies (it drives Chromium over a CDP pipe).
  The same benchmark runs in any browser via `?wfxbench=1`, which is the way to
  get a real number on the machine that feels slow.
- `scripts/wfx-visual-diff.mjs` — compares the two renderers by ink density per
  8×8 tile, the grain the 1-bit dither actually encodes.
- `?wfxgpu=0` (and `localStorage['cdp-web-wfx-gpu'] = '0'`, and
  `window.CDP_DISABLE_WFX_GPU` for host WebViews) forces the previous CPU
  renderer, which is kept intact and is also what runs automatically when WebGL2
  is unavailable, is software-rasterised, or the context is lost.

## [0.5.4] - 2026-08-11

### Removed
- **The MCP-B bridge** (`?webmcp=bridge` and the vendored `@mcp-b/global`).
  External MCP clients can drive the same 14 tools through the
  `window.__webmcp` debug surface instead (e.g. Claude Code via
  chrome-devtools-mcp's `evaluate_script`), without a third-party browser
  extension. Native WebMCP on `document.modelContext` is unchanged.

## [0.5.3] - 2026-08-11

### Added
- **[WebMCP](https://developer.chrome.com/docs/ai/webmcp) support.**
   The app registers 14 tools on the browser's
  `document.modelContext` so an AI agent can co-author the patch with you on
  the live canvas: search the ~250-effect catalog, add and cable nodes, tweak
  parameters, load audio and render — while you watch, tweak and undo.
  Available on cdp-web.app in Chrome 149+ via an origin trial (earlier
  Chrome: enable `chrome://flags/#enable-webmcp-testing`); WebMCP is expected
  to ship in Chrome around v157. In any other browser, opt in with
  `?webmcp=bridge`, which loads the vendored MCP-B bridge and makes the tab
  an MCP server that external clients (e.g. Claude, via the MCP-B extension)
  can drive. Tools return only patch structure and audio metadata — never
  audio bytes — and nothing is registered inside the plugin/extension
  WebViews. See the README's "AI agent tools (WebMCP)" section.

## [0.5.2] - 2026-08-11

### Added
- **The app now works offline.** A service worker caches everything the app
  needs — including all 242 on-demand CDP programs, the Faust compiler and the
  manual (~19 MB, seeded in the background on first visit) — and serves it
  when the network is gone. Online behaviour is unchanged: every request still
  goes to the network first, so a deploy is picked up on the next load. The
  code editor (Monaco) is cached the first time it is opened rather than up
  front. Browser only; the plugin and extension WebViews are untouched.
- **Window Controls Overlay.** Installed as an app on desktop Chrome/Edge, the
  GEM menu bar can now take over the title bar (opt in via the ⌄ in the title
  bar): edge-to-edge desktop, with the bar doubling as the window's drag
  handle and the menus laid out clear of the window buttons on both Windows
  and macOS.
- **The title bar and Android status bar follow the theme.** The browser's
  `theme-color` now tracks the active theme's paper colour instead of staying
  white over the terminal themes.

## [0.5.1] - 2026-08-09

### Fixed
- **A node's box is now tall enough to hold its ports.** The port columns are
  absolutely positioned, so a window with many sockets — a Gather with a dozen
  inputs, a multi-input Faust patch — ran them out past the bottom of its own
  box (#4). The window height now floors at whatever the taller port column
  needs: **+ input** grows the box live, **− input** shrinks it straight back,
  and everything that measures a node (desk growth, auto-arrange, marquee
  selection, the minimap) now sees its true extent. Rolled-up windows keep
  their deliberately tight bar-only look.
- **The plugin's REPITCH toggle is a host parameter.** In the plugin WebView
  the keyboard's repitch toggle now speaks the parameter bridge, so the native
  sampler applies the same remap to host-sequenced MIDI, the setting is
  restored with saved plugin state, and host automation can reach it.
  Standalone and extension behaviour is unchanged.

### Changed
- **Bumped cdp-wasm to v0.5.3** — see the cdp-wasm changelog.
- **The manual gained a Plugin page**, including how to route keyboard input
  to the plug-in in REAPER.

## [0.5.0] - 2026-08-09

De-slop-ification in progress.

### Added
- **Bumped cdp-wasm to v0.5.1** - see cdp-wasm changelog

- **Much improved documentation** and catalog/raw cdp consistency.

- **Removed KvR competition** from support page

- **Patch sharing via QR code.** in addition to other work.

- **Stored audio can be put back into the patch.** Every row of **Options ▸
  Stored audio…** now carries a **+** beside its **↓** and **✕**: it opens a new
  **Source** window holding that sound, so a file used earlier in the session is
  one click away instead of a trip back to the file picker. Double-clicking a row
  does the same, and the dialog stays open so several can be added one after
  another. The audio is read from the store at that moment rather than held in
  memory by the list, and the new Source adopts the stored copy instead of
  hashing and writing a second one.

- **A cache note in the transport bar.** Once the browser's audio store passes
  **100 MB**, a quiet *⛁ 130 MB cached* appears beside the bottom **▶ Play**
  button and opens **Stored audio…** when clicked. The store is invisible while
  it works and only ever grows, so a long session could park a few hundred MB on
  the machine with nothing on screen to say so. It goes away again once the store
  is back under 100 MB, and never shows in the plugin or the Live extension,
  where a native host keeps source audio in its own project state.

### Changed
- **The stored-audio list lines up.** File sizes sit in a fixed right-aligned
  column, so a 169.9 MB row no longer pushes its waveform left of an 88 KB one.

## [0.4.0] - 2026-08-03

**Any sound in a patch can now be dragged out of it.** Every window that holds
audio carries a **⠿** handle: drag it onto the desktop for a new Source, or out of
the window for a `.wav` on your desktop or a DAW track. Source audio also stops
evaporating on reload — it lives in a content-addressed browser store that the
patch merely points at.

### Added
- **The ⠿ drag handle, on every node that holds a sound.** It sits in the title
  bar next to **?** and the shade box, greyed out until there is something to
  drag. **Source**, **Generator** and **Faust** have one as soon as they hold
  audio; effect, **Raw process**, **PVOC Resynthesise** and **Pick** nodes get
  theirs after a **Run**, because those stages now keep the audio the runner
  computed on the way to the Output — so any point of a chain can be pulled
  out, not just the end (held in memory only, never serialized). Touch drags
  work as before: a tag follows the finger, and a plain tap drops the new
  Source in the middle of the view.
- **Bank file lists wherever a bank is produced.** Multi-output effects
  (**Partition**, **Isolate**, **Split channels**) and **Gather** list their
  files in the window body once they've run, each row with its own **▶**, **↓**
  and **⠿**, so an individual file can be auditioned, saved or dragged on its
  own — the same list the Output already showed, now shared.
- **Stored audio.** A Source is the one thing in a patch that can't be
  recomputed, and a sound dragged off a mid-chain node exists nowhere else, so
  the bytes go to a content-addressed IndexedDB store (`src/core/audio-store.js`)
  and the patch carries only the key. Identical sounds cost one copy, which is
  the common case once dragging shares one array between nodes. The waveform
  thumbnail moves into that record too: the two then share a lifetime, and a
  share link stops growing by ~3 KB per Source for peaks that barely compress.
  A patch keeps reading the old inline `wave`, and native hosts still embed
  audio in their own state. Opening a patch elsewhere gives Sources labelled
  **"name · not stored here"**.
- **Options ▸ Stored audio…** inspects the store: every sound with its
  waveform, size and whether the open patch uses it, plus play, save, remove
  and **Clear all**. Removing something in use asks first. If the browser
  refuses to store anything (private windows often do), the app says so in the
  Log and falls back to session-only audio.
- **Patch view hints.** An imported or programmatic patch may carry
  `view: { arrange, fit }` to ask for auto-arrange and zoom-to-fit on load;
  explicit `loadPatch` options still win, so recipes, undo/redo and host
  integrations keep choosing their own behaviour. The hints are deliberately
  not serialized — once opened, the arranged coordinates are ordinary patch
  state. `window.__patch` also exposes `arrange` and `zoomToFit`.

### Changed
- Engine updated to cdp-wasm 0.4.1 (documentation only upstream; `src/` and
  `wasm/` are byte-identical to the vendored 0.3.2 — the only change under
  `vendor/` is the package metadata). It carries the engine-side half of the
  patch view hints: `build-cdp-web-patches` now emits `view` on generated
  patches, and Help ▸ Release notes shows the engine's notes for it.
- The Output's **⤓ Drag me** button is gone; the ⠿ handle replaces it
  everywhere. Its four inline gesture paths (native AppKit drag, Option-drag,
  touch pointer capture, HTML5 `DownloadURL`) are now shared code rather than
  hard-wired to the Output's result.
- **In the plugin**, the plain mouse drag belongs to the OS, so **Option-drag**
  the handle for the in-patch gesture. Whatever is being dragged is also what
  loads the sampler, so dragging a bank file or a mid-chain node swaps the
  playable sample over to it.
- **The native drag-out bridge is a new contract.** The single `SDGFUI`
  message, which asked the host to drag the Output's rendered sample, is
  replaced by a two-step `PDGFUI` (materialise this sound
  as a temp WAV) then `BDGFUI` (pointer is down — start the OS drag session),
  because any node's sound can now be the one being dragged. A host advertises
  support by setting `window.CDPNativeDragOut = true`; without it cdp-web keeps
  the HTML5 drag rather than beginning a gesture nothing will finish, so an
  un-updated plugin build degrades instead of breaking. cdp-plugin implements
  the pair on both macOS and Windows.
- `npm test` now also runs `scripts/validate-patch-view.mjs`.

### Fixed
- **A fresh plugin WebView could save a default patch over the real one.**
  Hosts now answer with `CDPNoGraph()` when they have no stored graph, and the
  UI waits for that explicit yes-or-no before creating its default patch.
  Partial state is suppressed while a graph is being reconstructed, and host
  snapshots publish immediately.
- **Hosted previews survive a reload.** Source, Generator, Faust and Output
  waveforms are persisted as fixed-size envelopes (small WAVs embedded where
  practical) instead of vanishing, and cached Faust audio is no longer
  regenerated when an editor reopens — so reopening one doesn't rerun the
  processing graph.

## [0.3.1] - 2026-08-01

### Changed
- Engine updated to cdp-wasm 0.3.2 (documentation only upstream; `src/` and
  `wasm/` are unchanged since 0.3.0).

### Fixed
- The in-app release notes (Help ▸ Release notes) showed stale text:
  `manual.json` embeds both changelogs and is a committed derived artifact, so
  it went out of date whenever a changelog was edited without regenerating it.
  `npm test` now fails when it drifts.

## [0.3.0] - 2026-08-01

**This release makes the app usable on a phone.** It installs to the home screen
on iOS and Android; the patcher's double-click and right-click vocabulary now
has touch equivalents; the transport sits in a fixed bottom bar that clears the
home indicator instead of scrolling off with the Output window; the sampler bar
folds into a menu on narrow screens; and the waveform editor works under
fingers. Sharing a patch is one press rather than three taps through a menu, and
a share link can be opened by pasting it — the only way into an app added to an
iOS home screen.

It also carries everything from the unreleased 0.2.0: **bank cables** 
for the CDP programs that produce multiple files from one input, 
the **Pick** and **Gather** nodes that consume them, implicit
mixing, and multichannel playback. The app is relicensed to
**AGPL-3.0-or-later** and the engine now comes from the public `cdp-wasm` 
npm package. Details below.

### Added
- **Double-click gestures that save cabling by hand.** Double-click any output
  to cable it onward to the neighbouring window that will take it (nearest
  candidate to the right, ties broken by vertical overlap); **shift**-double-click
  sends it straight to the main Output, added to whatever is already there.
  Double-clicking an empty breakpoint socket spawns a Breakpoint node already
  wired to that parameter. Double-clicking a spectral **◇** socket bridges the
  domains — an empty ◇ input pulls the nearest spectral output to its left, or
  conjures a **PVOC Analyse** ahead of the node; a ◇ output with nothing
  spectral to its right gets a **PVOC Resynthesise** whose audio then travels on
  like any other. Dropping a spectral process into an audio patch is two
  double-clicks rather than four windows and four cables.
- **Installable as an app** (a web app manifest, icons and a favicon — the app
  had none): *Add to Home Screen* on iOS, *Install app* on Android/Chrome, or
  the address-bar install button on desktop, and it opens in its own window with
  no browser chrome. The icon is built from the same patcher artwork as the
  cdp-plugin App Store icon, in two framings — full-bleed, and a maskable one
  whose contents survive a launcher's circular crop — by the dev-only
  `scripts/make-icons.mjs` (needs ImageMagick; the outputs are committed).
  Nothing about how the app runs changes: it was already fully local.
- **Opening a share link by paste**, two ways: **File ▸ Open shared link…**
  takes a pasted link (it finds the link inside whatever text came with it), and
  pasting a link onto the desktop opens it too — a link is a whole patch, not a
  fragment to add to the current one, so ⌘V asks and then replaces the desktop
  rather than pasting. This is the only route into an app added to an **iOS home
  screen**: iOS opens links in the browser and won't hand them to an installed
  web app, where Android's WebAPK captures its own links and opens directly.
- **Bottom transport bar**: a slim always-on bar along the bottom edge with a
  centred ▶ Play. It does exactly what
  the spacebar does — stop if playing, otherwise play the Output, running it
  first when it's out of date — so the transport is in one fixed place instead
  of wherever the Output window happens to be, which on a phone is usually
  off-screen. The bar reserves `env(safe-area-inset-bottom)`, so its button
  clears an iPhone's home indicator and rounded corners rather than sitting
  under them. It also supersedes the sampler's paper footer strip, which existed
  to keep macOS's rounded window corners off the SAMPLER bar; the docks now
  stack on top of the transport bar and that strip is gone. The waveform editor
  stops short of the bar rather than covering it, and while it's up the bar
  plays and stops *its* audio — the same rule the spacebar already followed by
  yielding to the editor.
- **Sampler bar ⋯ menu**: the bar's controls need about 670px laid out side by
  side, and below that they were squeezed until their labels wrapped onto two
  lines. Narrower than 700px they now fold into a single ⋯ menu (ADSR, chromatic
  repitch, octave, all-notes-off), leaving the bar as SAMPLER · ⋯ · volume. The
  menu is also the only way to shift the octave by touch — until now that was
  the z / x keys and nothing else.
- **Unlock ranges**: right-click an effect or generator's title bar for
  **Unlock ranges**, which leaves the catalog's curated parameter spans behind.
  Those spans are the musically useful part of what a program accepts — usually
  a good deal narrower than CDP's own limits, so a slider has travel worth
  having. Unlocked, a parameter widens to the engine limit the catalog records,
  or where it records none simply stops clamping: typed values pass straight
  through and anything the program refuses fails with CDP's own message. The
  title bar dithers while a node is unlocked, and the flag travels with the
  patch. Constraints between parameters (a maximum that must sit above its
  minimum) stay enforced either way — those are the engine's rules, not taste.
  Re-locking pulls any strayed value back inside the curated span.
- **Share links**: File ▸ Share patch… packs the whole patch into a URL
  (compressed, in the `#` fragment — nothing is uploaded; the link *is* the
  patch). Opening a link loads the patch, asking first when a previous session
  would be replaced; corrupt links fall back gracefully.
- **URL sources**: a Source window's new **URL…** button loads audio from a web
  address. Only the address is stored, so URL sources survive save/load and
  share links with sound intact (the share dialog warns about disk-loaded
  sources, which can't travel in a URL). Non-WAV/AIFF formats decode via the
  browser; the server must allow cross-origin (CORS) fetches. The dialog offers
  the bundled CDP demo sounds (marimba, horn, speech, frog — the ones the
  sound-file recipes use) as one-click examples.
- **Named patches & Save as…**: File ▸ Save patch as… names the patch (kept in
  the patch's metadata, so the name travels with files, sessions and share
  links); Save patch… prompts on first save, then saves silently under the
  current name.
- **`.cdp` patch files**: patches save as `<name>.cdp` (JSON inside). Open
  patch… and desk drag-drop accept `.cdp` and legacy `.cdpweb.json`.
- **Save to a chosen location** (Chrome/Edge, File System Access API): patch
  saves open an OS save dialog and then overwrite that file in place; Open
  patch… keeps the file handle so Save updates the opened file. Rendered WAVs
  (Output ↓ Save, Save result…, waveform-editor export) get an OS save dialog
  per save. Other browsers keep the download flow.
- **Drop files onto the desktop**: audio files become loaded Source windows
  (cascading when several are dropped), Faust **`.dsp`** files become compiled
  Faust devices (generator vs effect picked from the code's audio inputs), and
  `.cdp` files open as the new patch. Unrecognised files log a hint instead of
  navigating the page away.
- **Code editor**: Faust nodes' inline code textarea is replaced by an
  "Edit code…" button opening a full-screen Monaco editor (lazy-loaded, with a
  plain-textarea fallback) — Faust syntax highlighting, colors derived from the
  active theme, and compile errors as inline markers plus an error strip.
- Editor bar menus: **Edit** (undo/redo, cut/copy/paste, select all,
  find/replace), **Presets** (the node's preset library) and **Compile**;
  ⌘/Ctrl+Enter compiles *and auditions* the result.
- **Audio preview strip** in the editor: the node's rendered sound as a mini
  waveform with play/loop and a moving playhead; edits grey it until
  recompiled. Faust **effects** preview too — the editor renders the cabled
  input chain through the effect, re-running on compile.
- The node's **parameter sliders are adopted into the editor** while it is
  open (same live controls, returned on close), so the values the render
  actually uses are visible and tweakable; slider changes re-render the
  preview automatically.
- ✎ **edit buttons on text widgets** — breakpoint tables, partials lists,
  generator data boxes and the raw-process $DATA box open in the same editor
  (numeric highlighting); the breakpoint table draws a **live envelope
  preview** while you type.
- The editor keeps its own persistent text-size zoom: ⌘/Ctrl +/−/0 while it
  is open, independent of the canvas zoom.

- **Bank cables** (▣): a whole set of sounds travelling one cable. Multi-output
  effects (partition, isolate, cantor, Split channels…) emit a bank; multi-input
  effects (rejoin, multimix, panorama) accept one.
- **Pick node** — take one sound out of a bank (with audition), and **Gather
  node** — collect sounds into a bank on growable inputs.
- The Output window renders bank results as a list with per-sound play/save and
  Save all.
- **Implicit mixing**: audio inputs accept any number of cables, summed at
  unity when the graph runs — layering chains into one Output (or any effect
  input) needs no Mix node.
- **Multichannel playback** through a pluggable output renderer: the device is
  asked for the file's channel count, with an odd→left/even→right fold-down
  when it can't take them all. Saved WAVs always keep full channel width; the
  mini waveform scope composites all channels.
- Bank machinery is tagged in the Process menu (▣ suffix) and quick-add palette
  (▣ bank in / ▣ bank out chips, searchable via "bank").
- Recipes: Partition & rejoin, Gather to channels, Crumble ring (8ch), Stereo
  split-process; Layered fifths now demonstrates implicit mixing.
- Manual: banks & multichannel guide page; the about box shows the engine
  version alongside the app's.
### Changed
- **Relicensed to AGPL-3.0-or-later**, with a new
  [`EXCEPTIONS.md`](EXCEPTIONS.md) recording additional grants that run
  alongside it. cdp-wasm is MIT/LGPL2.
- **The engine now comes from npm** — the public `cdp-wasm` package (`^0.3.1`),
  replacing the `@olilarkin/cdp-wasm` `file:` link to a sibling checkout. It
  ships its `.wasm` prebuilt, so building this app no longer needs a cdp-wasm
  checkout or the Emscripten SDK; `npm install` is enough. Version numbering
  now tracks cdp-wasm.
- **Share button in the menu bar**, in place of the sample-rate readout: one
  press to share the patch, on a phone as well as a desktop (where the menu bar
  collapses to a single icon and the File-menu command is three taps away). The
  session rate is still set — and shown, checked — under Options ▸ Sample rate.
  The button is absent where share links don't apply: in a plugin/embedded host,
  or a browser without CompressionStream.
- **Sharing now explains itself, and can use the OS share sheet.** File ▸ Copy
  share link… is now **File ▸ Share patch…**, and it always opens a dialog
  saying what a link is (the whole patch, packed into the URL — nothing
  uploaded) and what it can't carry: audio picked from disk stays on your disk,
  so those Sources open empty, while a Source loaded with **URL…** stores its
  address and travels with sound. Sources that will arrive empty are named, as
  before. The dialog also **names the patch** on the way out — the same name
  Save patch uses, pre-filled and travelling with the link — so a patch needn't
  arrive as "untitled". It offers **Copy link** and, where the platform has one
  (phones, macOS Safari), **Share…** — the native share sheet, so a link can go
  straight into a message rather than via the clipboard.
- The Generate and Process menus put the Faust devices below a plain rule
  instead of under a FAUST heading — they're one entry each, not a category.
- **Version out of the menu bar**: the title cell reads just the app name; the
  version moves to its tooltip, and stays in the About box and the pre-filled
  bug report. On a phone that cell is the whole title, and a version number is
  not what you want the app called.
- **Parameter rows**: a node's rows now share one grid, so every slider in a
  window is the same length instead of each row sizing itself — a row with a
  long label used to get a 39px slider next to a short label's 63px one. The
  label column is as wide as that node's widest label and no wider, and the ♪
  and ∿ columns are dropped entirely on nodes where nothing uses them (an effect
  like Rotor, which accepts no breakpoint envelope on any parameter, was paying
  a column of permanently disabled buttons on every row). The value column is
  sized from the widest reading a row could ever show rather than the one on
  screen, so dragging a slider through 7 → 0.35 → 12.50 no longer resizes the
  column and every slider with it. Rotor's sliders go from 39–63px to a uniform
  110px in the same window. Rows are also a consistent height now — a ♪ button
  used to push its row further apart than the rest.
- **All audio computation moved off the main thread.** The CDP engine runs in a
  worker (renders no longer freeze the UI; results are byte-identical), and
  Faust code both compiles *and* renders in a worker — a big DSP no longer
  locks the desktop while it compiles or generates. Both fall back to inline
  execution where workers are unavailable.
- Cancelling a save dialog no longer triggers a fallback download.

- Output duration is measured from the produced WAV, so effects that set their
  own length (tangent, crumble…) report correctly.
### Fixed
- **Touch gestures**: the patcher's double-click and right-click vocabulary was
  mouse-only — a touchscreen fires no reliable `dblclick` (and any handler that
  takes over pointerdown, like a cable drag, kills the one it might have got),
  and with `user-select: none` iOS raises no long-press `contextmenu` at all. A
  document-level recogniser now turns a double-tap into `dblclick` and a long
  press into `contextmenu`, so **double-tap** works on ports (auto-cable), the
  empty desk (quick add), title bars (roll up), the minimap (zoom-to-fit) and
  breakpoint editors, and **long press** opens the node / canvas menus. Both fire
  on release, or the menu they open is light-dismissed by the finger lifting.
- **Stale cable + button**: deleting a cable by clicking it left the "insert a
  process here" **+** hovering over nothing — removing the path fires no
  mouseleave, so it never hid. Clicking that + then spliced a node into a
  deleted edge, resurrecting the cable it was attached to.
- **Waveform editor toolbar on narrow screens**: it was a single clipped row, so
  on a phone the region tools — and the **×** close button, leaving Esc as the
  only way out — were cut off the right edge. It now wraps, and packs tighter
  below 700px so it costs one extra row rather than two.
- **Touch drag-out**: an Output's **⤓ Drag me** did nothing on a phone or tablet
  — it relied on HTML5 drag-and-drop, which touch never starts. Dragging it with
  a finger now carries a ghost across the canvas and drops a new Source where
  you let go; a plain tap drops one in the middle of the view. (Dragging out to
  the OS still isn't possible on touch — ↓ Save is that path.)
- **Touch zoom**: two-finger pinch on the canvas now zooms the patch (it was
  suppressed to stop the whole page scaling, but never wired to the canvas
  zoom); double-tapping the minimap runs "see everything" (zoom-to-fit) as
  double-click does on desktop — the tap-to-pan handler was swallowing the
  synthesized double-click. A pinch that starts on a window's title bar zooms
  instead of dragging the window.
- Menu-bar dropdowns (and selects / context menus) no longer flash for a frame
  at the wrong position when opened — they are now placed before the browser's
  first paint, closing a Popover-API timing window that showed most on Windows.
- Picking a local file (or cropping) over a URL source now correctly demotes it
  to a file source, so a saved patch no longer re-fetches the stale URL over
  the replaced audio.
- The no-popover WebView fallback now understands invoker-nested popovers, so
  menus opened from inside a modal no longer dismiss it.
- Mini-scope playheads no longer throw on hidden (zero-sized) waveform canvases.

- The pitch pipeline effects (`pitch.octmove`, `pitch.octmovedn`,
  `pitch.altharms`) never worked: they were given spectral ports but analyse
  internally and take ordinary audio. They now spawn with audio ports and list
  under Process.
- The headless recipe validator crashed on import in Node (popover fallback ran
  before the DOM stub).
## [0.1.0] - 2026-07-10

Initial release: GEM-desktop modular patcher for CDP in the browser — sources,
generators, effect and PVOC nodes, breakpoint envelopes, Faust devices, the
sampler keyboard, recipes, and the browsable manual. Also serves as the shared
UI for the VST plugin and Ableton Live extension.

[0.5.0]: https://github.com/cdp-wasm-suite/cdp-web/releases/tag/v0.5.0
[0.4.0]: https://github.com/cdp-wasm-suite/cdp-web/releases/tag/v0.4.0
[0.3.1]: https://github.com/cdp-wasm-suite/cdp-web/releases/tag/v0.3.1
[0.3.0]: https://github.com/cdp-wasm-suite/cdp-web/releases/tag/v0.3.0
[0.1.0]: https://github.com/cdp-wasm-suite/cdp-web/releases/tag/v0.1.0
