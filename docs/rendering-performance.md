# Rendering performance: backgrounds, textures and effects

The app must stay at 60 fps (16.7 ms per frame) while you drag a task or type. Data and
JavaScript are rarely the problem; painting pixels is. These rules come from measurements
made on 2026-11-06, after the 0.7.0 AppImage lagged badly on Linux (progress.md, "Lag on
Linux: parchment texture repaints").

## Why Linux sets the bar

Each OS paints the UI with a different engine:

| OS | Engine | Who ships it | Painting |
|---|---|---|---|
| Windows | WebView2 (Chromium) | Microsoft, updated with Edge | GPU |
| macOS | WKWebView (WebKit) | Apple, with the OS | GPU (Core Animation) |
| Linux .deb / .rpm / native | WebKitGTK | the distribution | GPU when the driver stack works |
| Linux AppImage | WebKitGTK **bundled** from the CI runner (Ubuntu 22.04) | us | often **CPU** |

The AppImage's WebKitGTK (2.50.4 in 0.7.0) chooses CPU or GPU painting for each page
itself, depending on the content; small CSS changes flip it, so you cannot steer it. On
the CPU path, every repaint is rasterized in software by `SkiaCPUWorker` threads. Design
for that worst case: whatever is fast there is fast everywhere.

Do not "fix" lag with `WEBKIT_DISABLE_DMABUF_RENDERER=1` or
`WEBKIT_DISABLE_COMPOSITING_MODE=1`: both made the bundled WebKit about 4x slower.

## Measured costs

`scripts/paint-bench` runs: a 1600x1000 page like the app, a card moving across the board
and a character typed every frame for 6 s. Laptop with Iris Xe, KWin Wayland.
Times are the average per frame.

| Background or effect | System WebKitGTK 2.54 | AppImage 2.50, CPU path |
|---|---|---|
| Flat colours (baseline) | 16.7 ms | 39 ms |
| `repeating-linear-gradient`, 1px stripes every 5 px (0.7.0 fibre) | 16.7 ms | **167 to 276 ms** |
| `repeating-linear-gradient`, a 1px line every 48 px | 16.7 ms | 53 ms |
| `radial-gradient` vignette | 16.7 ms | 42 ms |
| Small SVG tile (`url("data:image/svg+xml,...")`, repeated) | 16.7 ms | 17 ms* |
| PNG, full window, `background-size: cover` | 16.7 ms | 39 ms |
| Same, `background-attachment: fixed` | 16.7 ms | 40 ms |
| PNG 256 px noise tile, repeated | 16.7 ms | 40 ms |
| SVG `feTurbulence` noise tile | 16.7 ms | 17 ms* |
| `backdrop-filter: blur()` on the sidebar and a card | 16.7 ms | 36 ms |
| `filter: drop-shadow()` on every card | 16.7 ms | 17 ms* |
| Two-layer `box-shadow` (12/40 px) on every card | 16.7 ms | 31 ms |

The parchment theme's WebPs (2026-11-06, 0.7.0 AppImage, painting forced onto the CPU with
`WEBKIT_SKIA_ENABLE_CPU_RENDERING=1`, canvas and sidebar textured as in `src/index.css`):

| Background | System, CPU forced | AppImage, CPU forced |
|---|---|---|
| Flat colours (baseline) | 16.8 ms | 43.5 to 44.8 ms |
| Calfskin 1024 px tile (the default) | 16.7 ms | 49 ms |
| Calfskin + all four weathering layers | 27 ms | 50.4 ms |

Without forcing, both WebKits painted these pages on the GPU at 16.7 to 17.4 ms. The
weathering cost on the system CPU path comes from the three window-sized layers being
rescaled on every repaint (~3 ms each), not from `background-attachment: fixed` (26 ms
without it). That is why weathering is opt-in and off by default.

\* These pages switched the bundled WebKit to GPU painting, so they say little about the
CPU cost. Treat them as "fine", not as a speed-up to rely on.

The "AppImage 2.50, CPU path" column is the worst case. A row costs as much as the flat
baseline plus its own delta. Only gradients that repeat over a short distance are
catastrophic: their cost scales with the number of stripes in the repainted area.

## Rules

1. **No `repeating-linear-gradient` / `repeating-radial-gradient` / `repeating-conic-gradient`
   with a period under ~32 px on any large surface** (canvas, sidebar, sheets, menus). Draw
   fine patterns as an image tile instead (SVG data URI or PNG). A pattern that combines
   periods p and q needs a tile lcm(p, q) wide; see `.tex-canvas` in `src/index.css`.
2. **Images are cheap. Use them for texture.** A pre-rendered parchment PNG or WebP, full
   window (`background-size: cover`) or tiled, costs no more than a flat colour. Prefer
   WebP for photographic textures (a 1600x1000 parchment: 5 KB WebP vs 340 KB PNG). Keep
   the source image in the repo and bundle it with Vite (`url(./assets/...)`), never a
   remote URL. Size a full-window image for the largest common screen (2560 px wide at
   most) so it is not decoded larger than needed. A full-window image is rescaled on each
   CPU repaint (~3 ms per layer above); stack few of them, and prefer tiles drawn at their
   own size. Optional layers go behind a CSS variable that stays `none` until enabled, so
   they are never fetched or decoded while off (see the weathering in `src/index.css`).
   `scripts/parchment/generate.py` makes the parchment textures.
3. **`background-attachment: fixed` is allowed but pointless** on elements that do not
   scroll (the app root is `h-full overflow-hidden`). Leave it out unless the element
   scrolls and the texture must stay put.
4. **Smooth gradients are fine**: one or two `radial-gradient` / `linear-gradient` layers
   for vignettes and light falloff.
5. **Use blur sparingly**: `backdrop-filter` only on small or rarely visible surfaces
   (popovers, the command palette), not on the full sidebar or board. Large box-shadow
   stacks on every card add up on the CPU path. Prefer one soft shadow per card.
6. **The dark theme follows the same rules.** It is flat today; a texture added there
   needs the same treatment.
7. **Measure before you ship a new texture or effect.** Run the benchmark against the
   current release AppImage (below). Accept a change when the AppImage average stays
   within a few ms of its baseline and the system run stays at 16.7 ms.

## Boards

The board draws on Canvas 2D layers (ADR 043). Measured for W2 on 2026-11-29 with 5,000
elements, 1600x1000, device pixel ratio 1, in the WebKitGTK 2.50.4 of the 0.33.0 AppImage.
**The machine was WSL2 (Ryzen 5 7600, no `/dev/dri`), not the laptop of the table above**, and
forcing the CPU path changed little there: compare rows with each other, and measure again on
the laptop before W2 is done.

A throw-away page, in ms per frame (JS is the time spent in the frame's own code):

| What is drawn | Visible | Frame, avg | JS |
|---|---|---|---|
| Nothing moves | 63 | 16.3 | 0.0 |
| Full redraw at 50 %, culled | 208 | 17.3 | 7.3 |
| Full redraw at 10 %, full detail | 2,714 | **61.7** | 41.9 |
| Full redraw at 10 %, level of detail | 2,773 | 24.1 | 14.2 |
| Pan at 10 %: what is drawn moves, edges are drawn | | 17.5 | 6.4 |
| Drag of 50 on the interaction layer | 224 | 17.1 | 1.1 |
| A stroke being drawn, redrawn whole / last points only | 224 | 17.4 | 1.2 / 0.2 |

On the dev shell's WebKitGTK 2.54.2 (same machine) the dot background alone decided the frame:
a pattern fill of the layer cost about 20 ms, one path of small rects about 1 ms. The AppImage's
WebKit did not show this.

The engine itself (`features/boards/engine`), in the AppImage's WebKitGTK (`scripts/paint-bench/board.sh`). The first frame is the elements loaded
and drawn:

| | First frame | Frame, avg | p95 | JS |
|---|---|---|---|---|
| Pan at 100 % / 50 % / 10 % | 100 / 115 / 110 | 17.0 to 17.2 | 18 | 2.2 to 2.6 |
| Full redraw at 10 % | 111 | 25.9 | 30 | 15.8 |
| Full redraw at 25 % / 31 %, around the limits of detail | 135 / 127 | 21.5 / 21.1 | 25 | 15.6 |
| Full redraw at 50 % | 113 | 17.5 | 18 | 7.2 |
| Continuous zoom, 10 % to 100 % | 130 | 20.1 | 29 | 10.7 |
| Drag of 50 at 50 % | 121 | 17.4 | 19 | 2.4 |
| A pen stroke of 1,000 points, outlined anew every frame | 107 | 17.4 | 19 | 2.0 |

That is with W3's mix: 2,000 strokes (half of a pen, outlined), 2,000 stickies, 1,000 shapes,
texts, frames and curved connectors. Strokes below 30 % zoom are drawn as even lines through
fewer points. W2's mix (no strokes) was at 20.5 ms, p95 23, for the full redraw at 10 %.

Before text too small to read stopped being measured, and while the limit was 4 screen px, the
first frame at 10 % took 220 ms, a full redraw at 20 % had a p95 of 41 ms and the zoom one of
30 to 34 ms. The limit is 5 px, and below it a text's bars are made from its length alone.

Five others on the board (W6, `live` mode: their cursors and selections, one drags 40 elements,
one draws, one points with the laser), on the dev shell's WebKitGTK 2.54.2 of the same machine:
17.0 ms at 50 % and 17.1 at 100 % (p95 18, JS 3.7 and 4.0), beside 17.0 (JS 2.4) for the drag of 50
there. Not measured with an AppImage or on the laptop.

In the app itself (WebKitGTK 2.54.2 of the dev shell, debug build, real core, 1016x721), a board
of 5,000 elements shows its first pixels 173 to 191 ms after its link is followed (budget 300),
and panning and zooming it with the wheel keeps 16.7 ms (p95 17).

So: the layers, culling and level of detail of the plan hold; level of detail is required, not
an option. Panning moves the drawn pixels (whole device pixels) and draws the new edge, rather
than keeping a larger bitmap: no second canvas and no hitch when it is exhausted. Moved pixels
differ from a fresh drawing in at most 56 of 1.6 million (antialiased edges). Never fill a layer
with a pattern. Every budget for these kinds is met on this machine; the laptop, macOS and
Windows are still to be measured.

## Measuring

```sh
# candidate.css: the rules under test, in light mode, without the :root:not(.dark) prefix.
# Images it references by relative url() must sit next to it.
scripts/paint-bench/run.sh candidate.css ~/Downloads/task-master_<version>_amd64.AppImage
```

The board engine has its own page, with 5,000 elements and the real engine:

```sh
scripts/paint-bench/board.sh ~/Downloads/task-master_<version>_amd64.AppImage
```

In a Nix shell the harness may not build ("argument list too long") or may miss the host's
freetype when it loads the AppImage's libraries: build and run it from a shell without the dev
environment (`env -i HOME="$HOME" PATH=/usr/bin:/bin DISPLAY="$DISPLAY" ...`).

To measure the CPU path even when WebKit picks the GPU for the page (the runs marked *
above), prefix the command with `WEBKIT_SKIA_ENABLE_CPU_RENDERING=1`.

It needs gcc and the webkit2gtk-4.1 development files (on Arch, `webkit2gtk-4.1`). It
opens a window for about 10 s per run and prints, for the baseline and for your CSS, the
average and p95 frame time and `skia_cpu_s`, the seconds of software rasterization in the
6 s run. Read it like this:

- `avg_ms` near 16.7: smooth. Above ~25 ms you will feel it; above 50 ms it stutters.
- `skia_cpu_s` near 0: GPU painting. Near 9 to 10: CPU painting of a flat page. Much more
  than baseline: your CSS is expensive to rasterize.

To see where a running app spends its time without tools, compare per-thread CPU:

```sh
pid=$(pgrep -f WebKitWebProcess | head -1)
for t in /proc/$pid/task/*; do printf '%s ' "$(cat $t/comm)"; \
  awk '{sub(/^.*\) /,""); split($0,a," "); print (a[12]+a[13])/100 "s"}' $t/stat; done | sort -k2 -rn | head
```

`SkiaCPUWorker` dominating means painting; `WebKitWebProcess` (the main thread)
dominating means JavaScript, styles or layout.
