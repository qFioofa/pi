---
name: ascii-terminal-animation
description: >-
  Draw ASCII and braille art that actually reads inside a terminal cell grid — TUI
  mascots, status pets, spinners, progress art, dashboard glyphs. Covers braille 2x4
  dot geometry, filled-silhouette law, separation halos, ink budgets, deterministic
  tick frames, cell-character fallbacks and a text-only verification harness. Use when
  a task asks for ASCII animation, braille/TUI art, a mascot in a rail or sidebar, a
  cat/robot/clock that animates in the terminal, or when an existing cell-grid sprite
  looks like a blob.
---

# Terminal Cell-Grid Animation

Braille and ASCII art in a terminal is **pixel art with two constraints a browser never
has**: one glyph is one cell (so the horizontal resolution is the column count, not the
device pixel ratio), and cell glyphs are opaque — the viewer reads shapes, not
characters. Everything below comes from shipping an 11×8 braille cat in a 24-column
rail; the invariants are enforced by `scripts/cat-preview.mts` in this repo.

## The ten laws

1. **The cell is the pixel.** One glyph = one cell. Never build a `<span>`/DOM grid to
   fake resolution: 24 columns is 24 cells. Braille (`U+2800..U+28FF`) buys 2×4 dots per
   cell, so an 11×8 block is a 22×32 dot canvas — that is the whole budget.

2. **Dot space is isotropic.** A cell is roughly 1 wide × 2 tall and holds 2×4 dots, so
   one braille dot is square on screen. Draw with `rx`/`ry` measured in dots and a circle
   stays a circle: `ellipse(cx, cy, r, r)`. Do **not** compensate for cell aspect twice.

3. **Frames are pure functions of `tick`.** `frame(state, tick)` — no `Date.now()`, no
   `Math.random()`, no accumulated state. The host owns the clock (a 160 ms spinner house
   ≈ 6 fps), so a step must move something by ≥3 dots and a cycle should take 8–16 ticks,
   otherwise the animation either crawls or strobes.

4. **Silhouette first, details second.** A filled mass reads as a shape; a 1-dot line
   reads as noise and often disappears in quantisation. Fill bodies and heads, and when a
   line must survive (tail, legs, tongue) stroke it 2 dots wide (`line` twice, offset).

5. **Separation halo.** Two filled shapes that touch fuse into one blob. Before filling a
   head over a body, clear an ellipse of `r + 1.4` dots around it, then fill and re-draw
   the ears on top. This single rule turns "potato" into "cat".

6. **Details live in negative space.** Eyes and nose are *cleared* out of the filled head
   (`clear` a socket, then stamp a pupil back if open). Props — yarn, bowl, tongue, `z`,
   `?`, `!` — are drawn outside the silhouette, never inside it: ink on ink is invisible.

7. **Keep a one-dot gap between elements.** Braille dots are sub-cell; two elements one dot
   apart still render as separate cells, but zero dots apart merge. Also: painters clip
   silently — an out-of-bounds dot is dropped, so a figure "losing" a paw at the edge is a
   coordinate bug, not a rendering bug.

8. **Ink budget.** For an 11×8 block (88 cells), 25–50 ink cells reads; above ~55 the
   figure is mush and below ~20 it is a scattering of dots. Measure it (the harness prints
   `ink min..max` per state) instead of eyeballing.

9. **Every frame has a cell-character fallback.** Terminals without a braille font must
   still get a readable pose: hand-tune a separate 11×8 character design per state (eyes as
   `o`, closed as `-`, mouth `w`, props `z ? ! * o`), gated on a glyph probe
   (`PI_GLYPHS=0` in the pi-board). Never downsample braille to characters.

10. **Verify structure, text, and motion — not vibes.** Assert per frame: row count,
    cell width, no trailing whitespace (or always padded), no control characters, only
    braille cells in the braille path. Then print the dot grid as text and look at it; then
    diff consecutive frames to prove motion. Do this for every state and every tick in the
    cycle before claiming it works.

## Draw order (the recipe)

```
1. props behind    (bowl, floor line)
2. body masses     (filled ellipse / lozenge, fur spikes)
3. extremities     (tail, legs — 2-dot strokes)
4. head            (halo clear → fill → ears on top)
5. face            (socket clears → eyes → nose → mouth)
6. props in front  (yarn ring, tongue, z / ? / !, sparkles)
```

Deviating from this order is the usual cause of "the cat ate its own tail".

## Budget cheat sheet (22×32 dots, 11×8 cells)

| Element | Dots | Notes |
|---|---|---|
| head | `r` 3.7–4.8 (`ry = 0.9r`) | 4–5 cells wide; two eye sockets of `0.33r` fit with room |
| body | `rx` 5–7.2, `ry` 3.4–5 | head + body together ≈ 10–11 cells |
| legs / tail | 4.5–7 long, 2 dots thick | shorter than 4 dots vanishes at 6 fps |
| bowl / prop | half-width 4.2, 4–5 tall | 8–9 cells wide at the floor line |
| eye socket | `0.33r`, clear | pupil = 1 dot, “scare” = 1 dot + 1 dot |
| halo | `+1.4` around a filled shape | the only thing that separates head from body |

Vertical placement: props in rows 0–1, head rows 1–4, body rows 4–7. A figure that stops at
row 5 leaves a dead band that reads as a rendering bug.

## Verification harness

```bash
node scripts/cat-preview.mts                       # all states, braille, invariants
node scripts/cat-preview.mts thinking --frames 8 --stack   # one state, stacked frames
node scripts/cat-preview.mts --ascii               # PI_GLYPHS=0 fallback art
node scripts/cat-preview.mts idle --json           # machine-readable frames
```

Exit code 1 means an invariant broke (row count, width, trailing space, non-braille cell).
The text dot-grid view is the reliable way to judge a figure — a PNG at 22×32 is not
easier to read than the dots, and it cannot be diffed.

## Anti-patterns

- Filled head + filled body, no halo → one blob.
- Eyes bigger than `0.4r` → the head turns into two holes.
- Filled mass drawn with `outline` → dashed, half-missing contours at 2-dot resolution.
- Per-frame `Math.random()` jitter → flicker, and unreproducible frames.
- One huge `draw()` with absolute magic numbers per state → untunable; keep per-state
  composers that share `head()`, `stroke()`, `fur()`, `yarn()`, `bowl()` primitives.
- ANSI colours inside the art module → the host owns styling (rail tone per run state).
- Duplicating the tick clock in the art (`tick * 0.42` twice with different constants) →
  limbs desync; derive every periodic from one shared phase.
