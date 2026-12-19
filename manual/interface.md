> **⚠ WORK IN PROGRESS** — this documentation is a work in progress
# The patcher

Every CDP/Catalog process is a box in the node patcher UI and you connect 
them together with patch cables to build a sound processing chain. Effectively
this is like chaining the CDP command line programs-  which operate on one
audio file after another - however, due to the fact that cdp-wasm uses a virtual
file system, you don't work with the intermediate files directly. It's important
to understand that unlike Max MSP, Reaktor etc, the cables here are representing
connections between offline processes - not realtime signals or messages.

## Adding and arranging processes

- **Double-click the empty desk** (or press **⌘K / Ctrl-K**) to open a search
  box over the whole catalogue. Type a few letters, use ↑/↓ and **Enter**, and
  the process drops where you clicked. Spectral processes are tagged **◈
  spectral** in the list.
- You can also add from the **menus** at the top.
- **Drag a window** by its title bar. **Right-click the title bar to rename** a
  node. A **Source** is titled after the file it
  holds until you give it a name of your own.
- **Pan** the desktop by scrolling (trackpad, scrollbars), by dragging the minimap,
  or with one finger on a touchscreen. **Zoom** with a trackpad pinch, a
  **two-finger pinch** on a touchscreen, or **Ctrl + scroll** — the view zooms
  toward the pointer / the middle of the pinch (0.25× – 3×).
- **Select** by dragging a marquee across empty desk; **Shift-drag** adds to the
  selection. A single click on empty desk clears it.
- **Delete** the selected windows with **Delete** or **Backspace**. **Escape**
  clears the selection.
- **Drop files from your computer** straight onto the desktop: an **audio file**
  becomes a Source window with the sound loaded, a **Faust `.dsp` file**
  becomes a Faust device (compiled, sliders built), a **Csound `.csd` file**
  becomes a Csound device, and a **`.cdp` patch file**
  opens as the new patch (see [saving & sharing](sharing.md)).

Every process in those menus is one *mode* of one CDP program, with its arguments
named and ranged for a slider. If you know CDP and want to see — or step outside —
what that curation decided, read [the catalog and CDP](guide/catalog-and-cdp.md);
**File ▸ Add raw CDP process** runs any bundled program with CDP's own
arguments.

## Parameters, ranges and unlocking

Each process shows one row per parameter: a slider, the current value, a **∿**
button to make it [vary over time](guide/breakpoints.md), and — on rate and time
parameters — a **♪** picker that snaps the value to a note division at the project
tempo. **Right-click a slider** to type an exact value; the prompt shows the span
it will accept.

Clicking **∿** again switches the parameter back to its slider value. The
envelope is not lost: it is kept with the patch while it is off, and the same
curve returns the next time ∿ is switched on. To discard the envelope for good,
choose **Preset ▾ ▸ Clear envelope** in its editor.

That span is a **curated musical range**, not the limit of the underlying CDP
program. Ranges here are sized to the part of a program that is worth having under
a slider, which is usually a good deal narrower than what CDP itself will take —
so a slider has travel worth having instead of one usable degree at the far left.
The [catalog and CDP](guide/catalog-and-cdp.md) page explains what else the
curation decides on your behalf, including the mode each process runs and the
arguments it fixes.

**Unlock ranges** leaves that span behind. Right-click a process's **title bar**
and choose it:

- A parameter widens to the engine limit on record, or — where none is recorded —
  simply stops clamping. Typed values pass straight through, and anything the
  program refuses fails with CDP's own message in the [Log](#the-log).
- The title bar **dithers** while a process is unlocked, and the flag is saved
  with the patch.
- Constraints *between* parameters (a maximum that has to sit above its minimum)
  stay enforced either way — those are the engine's rules, not taste.
- **Re-locking pulls any strayed value back** inside the curated span.

The same right-click menu has **CDP help** (also the **?** in the title bar),
which opens a panel inside the window: a plain-language description of the process
and its controls. On a **Raw process** node the same button shows CDP's own usage
text for the mode you typed, printed by the program itself.

## Sockets: the shape is the signal

Every input and output is a small socket ○ on the edge of a window. Its **shape
tells you what flows through it**, and only matching shapes connect:

- **■ Square — audio.** Ordinary sound. Most nodes have square in/out sockets.
- **◆ Diamond — spectral.** Phase-vocoder (PVOC) analysis data, *not* audio.
  Spectral effects work in this domain and must sit between a **PVOC Analyse**
  node (audio → spectral) and a **PVOC Resynthesise** node (spectral → audio).
  See the [spectral guide](guide/spectral-pvoc.md).
- **● Circle — breakpoint.** A control input for a parameter that can *change
  over time*. Feed it an envelope from a [Breakpoint node](guide/breakpoints.md).
- **▣ Stacked square — bank.** A whole *set* of sounds travelling one cable.
  Multi-output effects (partition, isolate…) produce a bank; multi-input
  effects (rejoin, multimix, panorama…) and the **Pick**/**Gather** nodes
  consume or build one. See [banks & multichannel](guide/banks-and-multichannel.md).

A **filled (ink) socket** already has a cable attached; a hollow one is free.
Outputs can fan out to many cables. **Audio inputs take any number of cables** —
the sounds are mixed (summed at unity, like a DAW bus) when the graph runs, so
layering two chains into one Output or one effect input needs no extra node.
For per-source level control, put a *Mix two sounds* node (or gain effects) in
the chain instead. Spectral, breakpoint and bank inputs take a **single** cable.

**Shapes must match.** You can't run a square (audio) output into a diamond
(spectral) input — the connection is refused and the [log](#the-log) explains
why, e.g. *"cannot connect: type mismatch (audio → spectral) — hint: insert a
PVOC Analyse node"*. While you drag a cable, valid targets highlight with a ring
and incompatible ones show a dithered, crossed-out fill.

## Cables

Drag from any socket to another to make a cable. Like the sockets, a cable's
**line style names its signal**, in the same ink colour throughout:

- **Audio** — a solid line.
- **Spectral** — a dashed line (`– – –`).
- **Breakpoint / control** — a fine dotted line.
- **Bank** — a thicker long-dashed line (a set of sounds in one cable).

Cables are curves; hover one to thicken it. **Click a cable to delete it.**
Hovering an audio or spectral cable also pops a small **+** button at its
midpoint — click it to splice a new process into that connection.

### Socket shortcuts

A few double-click gestures save cabling by hand (**double-tap** on a
touchscreen; **long press** stands in for a right-click):

- **Double-click any output** → cable it onward to the neighbouring window that
  will take it. Candidates must sit to the *right* of the socket, and the
  nearest one horizontally wins; being level with the socket (a window whose
  height spans it) breaks ties, but only counts for half a pixel per pixel, so a
  clearly closer window wins even off the row. On the chosen window an unused
  input is preferred. With nothing adjacent to take the cable it goes to the
  main **Output** instead.
- **Shift-double-click an audio output** → send it straight to the main
  **Output**, *added* to what's already there (audio inputs mix implicitly).
- **Double-click an empty breakpoint socket** → spawn a Breakpoint node already
  wired to that parameter.
- **Double-click a spectral (◇) socket** → bridge the domains. An empty ◇ input
  takes the nearest spectral output to its left; with none there, a **PVOC
  Analyse** appears ahead of the node, fed by the nearest sound to *its* left. A
  ◇ output with no spectral input to its right gets a **PVOC Resynthesise**,
  whose audio then travels on like any other output (to a neighbour, or the main
  **Output**). So dropping a spectral process into an audio patch takes two
  double-clicks, not four windows and four cables.

## Play and Loop

Nodes that *hold a sound* carry a transport — a **▶ Play** button and a **⟳
Loop** toggle: **Source** nodes, **Generator**, **Faust** and **Csound** nodes, and the
**Output**. Processing nodes (effects, PVOC) have no transport of their own —
to hear an effect, route it to an Output and render.

- **▶ Play** auditions that node's current sound; the button becomes **■ Stop**
  while it plays. Playback is a **single shared voice** — starting one sound
  stops any other, so only one thing is ever heard at a time.
- **⟳ Loop** toggles looping for that node; if it's already playing, the change
  takes effect immediately.
- **Spacebar** is the global transport. If something is playing it stops;
  otherwise it plays the active Output — **rendering it first if it's out of
  date**. (Space is ignored while you're typing in a field or editing a
  waveform.)

A transport button is greyed out until its node actually has audio to play.

A **Source** also has a **Normalise** button here. It scales the sound so its
loudest peak reaches full scale (0 dBFS), with the same gain on every channel so
the stereo balance is kept. The Source's audio is replaced; **Undo** brings the
original back. Normalising a **URL…** source turns it into a local one, so it no
longer travels with a share link.

## The envelope editor

Any parameter that can vary over time carries a **∿** toggle: switch it on and a
small breakpoint graph appears in the node window. A separate **Breakpoint** node
(Process ▸ Breakpoint envelope) does the same, cabled into a parameter's ● socket.
Both are the same little widget — fine for a quick shape, cramped for anything
precise, and drawn over a blank grid, so placing a point *against the sound it
shapes* is guesswork.

The **⤢** button on any envelope — and **View ▸ Envelope editor…** — opens the
full-screen editor. It lists **every envelope in the patch** down the left,
grouped by the window that owns them, and draws them over a **waveform of your
choosing**:

- **Backdrop** — the dropdown at the top left picks which sound in the patch the
  envelopes are drawn over (any Source, Generator, Faust node, or rendered
  Output). Choosing the sound is deliberately up to you: nothing is assumed about
  which one reaches a given node.
- **The time axis is real seconds** of that backdrop, and each envelope is placed
  on it exactly as it will be at render time — a normalised (0–1) curve stretches
  across the sound's whole duration, a seconds curve sits at its true times, a
  beat curve maps through the project tempo. So where you draw a point is where it
  lands.
- **One envelope is active** — bold, with draggable handles, owning the labelled
  value axis on the left. The rest are drawn faint for reference. Click a faint
  curve, or its row in the list, to take it over; the **●/○** button hides or
  shows an inactive one.
- **Editing** matches the inline graph: drag a point, double-click empty space to
  add one, double-click a point to remove it, right-click to type an exact
  time/value. **Drag on empty stage to marquee-select** a group of points
  (Shift extends the selection): selected handles fill solid, dragging any one
  of them moves the whole group — time and value together, stopped cleanly at
  unselected neighbours and the stage edges, and on a log axis a vertical drag
  transposes rather than offsets. **Delete** removes the selected points
  (endpoints stay), **Escape** deselects (and closes the editor when nothing is
  selected), and a plain click on empty stage drops the selection. The **y**
  and **x** buttons flip the active envelope between
  normalised and real value units, and between 0–1 / seconds / tempo beats; in
  beat mode points snap to the grid (hold **Alt** to drag freely).
- **The value axis view is adjustable** — display only, the stored points never
  change. **y lin / y LOG** switches the active envelope's axis to a logarithmic
  scale: equal space per octave, a piano-roll view where a harmonic series reads
  as the musical shape it is instead of bunching at the bottom. The **y full ▾**
  menu picks what the axis spans: the parameter's **full range**, a **fit to the
  data** (so a curve using a sliver of a huge range fills the stage), or a
  **custom** min–max you type. Each envelope remembers its view while the patch
  is open. The inline graph has the same two toggles, as **fit** and **log**.
- **✏ Draw** switches to a freehand pencil: drag across the stage to draw the
  active envelope directly, following the pointer. The stroke is lightly smoothed
  and simplified as you release, so a fast or shaky drag gives a clean curve
  rather than a spiky one. It replaces only the points in the time span you
  sweep, so you can redraw a section without disturbing the rest. Zoom and pan
  still work (wheel / space-drag / two fingers). Click **✏ Draw** again for
  point-editing — or skip the mode entirely and **hold Alt to draw** mid-edit
  (starting away from a handle; Alt *on* a handle still means drag without
  beat-grid snap). The cursor becomes a pencil whenever a drag would draw.
- **▶ Play renders and auditions the Output.** Pressing it (or the spacebar, or
  the app's bottom transport bar) renders the patch with the current envelopes
  and plays the result — a tweak-then-play loop hears the modified output while
  the stage keeps showing whichever waveform you chose to draw against. It only
  re-renders when something has changed, so replaying is instant. To *see* the
  result too, pick the Output in the backdrop dropdown: the render refreshes
  every node's held audio, and the shown backdrop updates with it.
- **Wheel** zooms under the cursor, **space-drag** pans, **⤢ Fit** resets.
- **⇩ Extract** lifts the backdrop's own **amplitude contour** into the active
  envelope (CDP's `envel extract`): the curve snaps onto the waveform it came
  from, in real seconds, ready to edit. A prompt sets the scanning **window**
  (smaller tracks fast transients, larger smooths) and how much to **thin** the
  points. The result is a normalised 0–1 shape, so it drives any parameter — a
  natural way to make one sound's dynamics shape another's.
- **♪ Pitch** lifts the backdrop's **pitch contour** in **Hz** (CDP's `repitch
  getpitch`), stored as real values — so it's meant for a frequency-unit target
  (a filter cutoff, a transpose) where Hz is the parameter's own unit. Material
  that isn't pitched (noise, percussion) tracks little or nothing, and the editor
  says so rather than drawing a bogus line.
- **⤳ Warp** transforms the **active** envelope's shape in place — no backdrop
  needed. The transforms follow CDP's `envel replot` mode for mode, but run
  natively and instantly, on any envelope: parameters read as fractions of the
  target's range, so **Normalise** sweeps a curve up to the range's top and
  **Invert** mirrors within it, whether the values are 0–1 or 110–880 Hz.
  Parameter-free modes (**Normalise**, **Reverse**, **Ceiling**) apply on
  click; the rest (**Invert**, **Gate**, **Ducked**, **Exaggerate**,
  **Limit**, …) open a small dialog and **preview live on the stage** as you
  type — Apply keeps the result, Cancel puts the original back. The natural
  pairing is Extract-then-Warp: pull a sound's amplitude contour, then
  **Invert** or **Ducked** it so one sound's loudness *lowers* a parameter —
  sidechain-style ducking — or **Gate** it for a chopped shape.

Edits are live — the node window behind the editor updates as you draw, and the
patch is marked for re-render just as an inline edit would be.

## The Output node, rendering, and the "stale" grey-out

An **Output** node is where a chain is rendered to a finished sound. It has:

- **Run** — renders the whole upstream graph into one buffer.
- **▶ Play / ⟳ Loop** — audition the rendered result (enabled only after a
  successful Run).
- **↓ Save** — save the rendered WAV. In Chrome/Edge an OS save dialog lets
  you pick the location; other browsers download to the Downloads folder.
- **⠿** — the drag handle in the title bar (see below).

Whenever you change anything upstream — a cable, a parameter, a source — the
render is now **out of date**, so the Output window **shades itself grey** and a
**✱** appears on the **Run** button to signal "re-render me". Play stays available
(it plays the last render) but the grey is your cue that what you'd hear no
longer matches the patch. Press **Run** (or **Space**) to bring it up to date.
Turn on **Options ▸ Auto Render** to re-render automatically as you work.

**Options ▸ Spectral analysis** chooses how every PVOC analysis in the patch is
made — the number of analysis points and the window overlap. It is saved with
the patch; see [PVOC/Spectral](guide/spectral-pvoc.md#analysis-settings-points-and-overlap).

## Dragging sounds out — the ⠿ handle

Every window that holds a sound carries a **⠿** handle in its title bar, next to
the **?** and **▾** buttons. Drag it to take that sound somewhere:

- **Onto the desktop** → a new **Source** node lands where you let go, holding that
  sound. This is how you freeze a stage of a chain and build on it, or branch a
  patch without re-rendering the same thing twice.
- **Out of the window** → a `.wav` file, dropped on your desktop, Finder or a
  DAW track.

The handle is greyed out until the node actually has a sound. **Source**,
**Generator** and **Faust** nodes have one as soon as they hold audio; effect,
**Raw process**, **PVOC Resynthesise** and **Pick** nodes get theirs after a
**Run** — the runner computes every stage on the way to the Output, and each
node keeps its own result, so *any* point of a chain can be dragged out, not
just the end.

On a touchscreen, drag the handle with your finger — a small tag follows it, and
releasing over the desktop drops the new Source there. A plain tap (no movement)
drops it in the middle of the view. Dropping *out* of the page isn't possible on
a touchscreen; use **↓ Save** instead.

Nodes that produce a **bank** — multi-output effects like **Partition** or
**Isolate**, **Split channels**, and **Gather** — have no single sound to hang
off the title bar. They list their files in the window body instead once they've
run, and each row carries its own **▶**, **↓** and **⠿**, so an individual file
can be auditioned, saved or dragged on its own. The **Output** node does the same
when a bank is cabled into it.

## Stored audio — what survives a reload

A **Source** is the one thing in a patch that can't be recomputed: a generator
regenerates from its parameters and an **Output** re-renders from the chain, but
a file you chose — or a sound you dragged out of a node — exists nowhere else.
So in the browser, Source audio is kept in a **local store**, and the patch
records only which sound to fetch. Close the tab and come back and your Sources
still have their sound.

Two things follow from that:

- **It's tied to this browser on this machine.** A patch file or a share link
  carries no audio, so opening one elsewhere gives you Sources labelled
  **"name · not stored here"** — you can see which file each one wants, but you
  have to reopen it. A **URL…** source is the one kind that travels with its
  sound.
- **Identical sounds are stored once.** The store is keyed by the audio itself,
  so dragging a node's **⠿** to make three Sources from one sound costs one copy,
  not three.

The sound's waveform is kept with it rather than in the patch, so the two always
agree: the patch stays tiny (a share link doesn't grow by ~3 KB per Source), and
clearing a sound never leaves a picture of audio that has gone.

**Options ▸ Stored audio…** shows what's there: every sound with its waveform,
its size and whether the open patch is using it, plus **▶** to hear it, **+** to
add it to the patch, **↓** to save it to disk and **✕** to remove it. **Clear
all** empties the store. Removing a sound the open patch relies on asks first —
that Source will reopen with only its name. If the browser refuses to store
anything (private windows often do), the app says so in the Log and keeps
working; the audio just lasts the session.

The list is also the quickest way back to a sound you used earlier: **+** opens a
new **Source** window holding it (**double-clicking** the row does the same), and
the dialog stays open so you can add several one after another. The new Source
shares the stored copy rather than making a second one, so nothing is duplicated
on disk.

Once the store passes **100 MB**, a note appears beside the **▶ Play** button at
the bottom of the screen — *⛁ 130 MB cached* — because the store is otherwise
invisible and only ever grows. Click it to open this dialog and clear out what
you no longer need. It disappears again once the store is back under 100 MB.

In the **plugin** none of this applies: source audio is saved into the DAW's own
project state, so it travels with the project.

## Sub-patchers

A **sub-patcher** packs a network of windows into a single window, so a crowded
patch can be tidied into parts and a chain you use often travels as one unit.

- **Edit ▸ Encapsulate** (**⌘G** / **Ctrl+G**) puts the selected windows inside a
  new Sub-patcher. Cables between the chosen windows go inside with them, and
  every cable that crossed the edge of the selection now runs through a socket on
  the Sub-patcher. The windows themselves move in unchanged: rendered sounds,
  compiled Faust and Csound code and their settings all come with them.
- **Edit ▸ De-encapsulate** (**⌘⇧G** / **Ctrl+Shift+G**) does the reverse. The
  contents come back out where the Sub-patcher stood, and its cables join up again.
- Each is one step of **Edit ▸ Undo**.

A selection can't be encapsulated if it contains an **Output** window (the Output
always stays on the main patch), or if a chain leaves the selection and comes
back into it. Packing a chain like that into one window would feed the window
back into itself, so the message names the window to add or leave out.

The Sub-patcher window shows a small **picture of what's inside**. To go in,
**double-click** the picture (or press **Open ▸**). The windows inside are fully
editable, and a sub-patcher can hold further sub-patchers. A bar at the top left
shows where you are, e.g. **Main ▸ Granular ▸ Echo**; click a name to go back up.
You can also press **Esc** (once more if windows are selected) or right-click the empty desk and choose **Up to…**. Each level
remembers its own zoom and scroll.

Inside, **Inlet** and **Outlet** windows are the Sub-patcher's sockets. Each one
carries one kind of signal (audio, spectral, bank or breakpoint), chosen when you
add it: right-click the empty desk ▸ **Add inlet** / **Add outlet**, or search
for "inlet" in the quick-add palette. The sockets on the Sub-patcher window run
in the inlets' and outlets' top-to-bottom order, and **renaming** an inlet or
outlet names its socket. Deleting one drops its socket and any cable on it.

- Several sounds cabled into one **audio** socket mix together, as on any audio
  input.
- A **breakpoint** socket carries an envelope in: cable a Breakpoint window on
  the outside into it, and its inlet on the inside into any parameter's ○ input.
- An inlet with nothing cabled to it on the outside carries nothing.

Sub-patchers save inside `.cdp` files and share links, and copy, paste and
duplicate like any other window. A patch with sub-patchers opened in an older
cdp-web loads without them.

## The minimap

When a patch grows larger than the visible desk, a **minimap** appears in the
bottom-right corner. It draws every window as a small block, with an outlined
rectangle showing your current view.

- **Drag or click** the minimap to pan — the spot you point at is centred in the
  view.
- **Double-click** (or **double-tap**) the minimap to **zoom-to-fit** the whole
  patch ("see everything").

The minimap shows itself only when needed and hides when the whole patch already
fits on screen; there's no switch to toggle it.

## The sampler keyboard

Along the bottom of the screen is an on-screen **sampler keyboard**. It isn't a
node in the graph — it's a 16-voice instrument that always holds the **most
recently rendered Output**. Every time you **Run** an Output, that sound is
loaded into the sampler, so you can immediately play it back **pitched across the
keys** (middle C plays it at its original pitch; other keys transpose it).

- Play with the mouse/touch or your computer keys; **z / x** shift the octave.
- **VOL** sets the level, and there's a **panic** button to silence stuck notes.
- A **chromatic / repitch toggle** switches between playing every key at the
  sample's native pitch and pitching each key musically.

It's the fastest way to turn a rendered CDP transformation into something
playable — render a chain, then play it as an instrument.

## The Log

A collapsible **LOG** bar sits at the bottom of the screen. It's the app's status
console: it reports renders finishing (*"done — N bytes"*), files saved, and why
a connection was refused, with hints on how to fix it. If something fails the log
reveals itself so the error isn't missed.

Click the **▾ / ▸** button (or double-click the bar) to collapse or expand it;
your choice is remembered between sessions.

