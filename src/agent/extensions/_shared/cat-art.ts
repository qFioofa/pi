/**
 * Braille cat art. Pure geometry: no Pi imports, no glyph probing, no ANSI.
 *
 * Canvas: `CAT_WIDTH * 2 x CAT_HEIGHT * 4` braille dots (22 x 32). A cell holds
 * 2 x 4 dots and is twice as tall as wide, so a dot is square on screen and
 * every figure is measured in dots (1 dot ~ 1/2 cell wide, ~1/4 cell tall).
 *
 * Tone layers: the art module stays color-free, but every dot records which
 * *logical* layer it belongs to (`CatTone`). The host maps those names to the
 * theme palette — `fur` is the run-state tone, `ink` the accent used for eyes
 * and nose, `shadow` the floor ellipse, `prop`/`yarn`/`thread`/`bowl` the
 * accessories. This is what turns a single-color silhouette into a readable
 * figure: the eye socket is cleared out of the head and a one-dot `ink` pupil
 * is stamped back, so an eye reads as "ring around a warm dot" instead of a
 * hole.
 *
 * Rules (mirrors the ascii-terminal-animation skill, pixels -> cells):
 *  - filled silhouette, not line art: a 1-dot line vanishes in quantisation;
 *  - a cleared halo of `r + 1.4` around the head is the only thing that keeps
 *    head and body from fusing, so every pose clears its neck;
 *  - details live in negative space: an eye socket is *cleared*, then a pupil
 *    dot is stamped back in `ink`; the mouth is cleared; props sit outside
 *    the body (ink on ink is invisible);
 *  - every limb is a 2-dot stroke and no two limbs are closer than 1 dot, or
 *    the cells fuse into a blob;
 *  - ears are filled triangles whose base sits on the skull surface: an apex
 *    anchored inside the skull leaves a 1-dot spike;
 *  - nothing may be painted outside the canvas (painters clip silently), see
 *    `BrailleCanvas.clipped`;
 *  - a frame is a pure function of `tick`, reproducible via
 *    `scripts/cat-preview.mts`.
 *
 * Shared layout, in dot rows (a pose that stops early reads as a bug):
 *   0..7   props: z, ?, !, sparkles, yarn
 *   8..17  head + ears
 *   17..28 body, legs, tail
 *   28..30 floor shadow (grounds the figure, separates it from the rail)
 */

export type CatState = "idle" | "thinking" | "working" | "done" | "error";

/** Logical layer a dot belongs to; the host maps these to theme colors. */
export type CatTone = "fur" | "ink" | "shadow" | "prop" | "yarn" | "thread" | "bowl";

export const CAT_WIDTH = 11;
export const CAT_HEIGHT = 8;

const DOT_W = CAT_WIDTH * 2;
const DOT_H = CAT_HEIGHT * 4;

type Point = readonly [number, number];
type Paint = "set" | "clear" | "outline";

const TONES: readonly CatTone[] = ["fur", "ink", "shadow", "prop", "yarn", "thread", "bowl"];
const TONE_ID: Readonly<Record<CatTone, number>> = {
  fur: 0,
  ink: 1,
  shadow: 2,
  prop: 3,
  yarn: 4,
  thread: 5,
  bowl: 6,
};
/** No layer yet: the dot has been cleared (or never painted). */
const EMPTY = 255;

/** Braille dot masks: `[dx, dy, mask]` with dx in {0,1}, dy in {0..3}. */
const DOTS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0x01],
  [0, 1, 0x02],
  [0, 2, 0x04],
  [0, 3, 0x40],
  [1, 0, 0x08],
  [1, 1, 0x10],
  [1, 2, 0x20],
  [1, 3, 0x80],
];

export class BrailleCanvas {
  private readonly cells = new Uint8Array(CAT_WIDTH * CAT_HEIGHT);
  /** Per dot position (py * DOT_W + px): layer id, `EMPTY` when unset. */
  private readonly dotLayer = new Uint8Array(DOT_W * DOT_H).fill(EMPTY);

  private offCanvas = 0;

  /** Dots that fell outside the canvas: a coordinate bug, not a render bug. */
  get clipped(): number {
    return this.offCanvas;
  }

  set(x: number, y: number, tone: CatTone = "fur"): void {
    this.paint(x, y, "set", tone);
  }

  clear(x: number, y: number): void {
    this.paint(x, y, "clear", "fur");
  }

  private paint(x: number, y: number, mode: "set" | "clear", tone: CatTone = "fur"): void {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < 0 || px >= DOT_W || py < 0 || py >= DOT_H) {
      this.offCanvas += 1;
      return;
    }
    const cell = Math.floor(py / 4) * CAT_WIDTH + Math.floor(px / 2);
    const dot = DOTS.find(([dx, dy]) => dx === px % 2 && dy === py % 4)?.[2] ?? 0;
    const index = py * DOT_W + px;
    if (mode === "set") {
      this.cells[cell] |= dot;
      this.dotLayer[index] = TONE_ID[tone] ?? 0;
    } else {
      this.cells[cell] &= ~dot;
      this.dotLayer[index] = EMPTY;
    }
  }

  line(x0: number, y0: number, x1: number, y1: number, mode: "set" | "clear" = "set", tone: CatTone = "fur"): void {
    let x = Math.round(x0);
    let y = Math.round(y0);
    const endX = Math.round(x1);
    const endY = Math.round(y1);
    const dx = Math.abs(endX - x);
    const dy = Math.abs(endY - y);
    const sx = x < endX ? 1 : -1;
    const sy = y < endY ? 1 : -1;
    let err = dx - dy;
    for (;;) {
      this.paint(x, y, mode, tone);
      if (x === endX && y === endY) break;
      const e2 = err * 2;
      if (e2 > -dy) {
        err -= dy;
        x += sx;
      }
      if (e2 < dx) {
        err += dx;
        y += sy;
      }
    }
  }

  /** Two-dot stroke, for tails and legs that must not disappear. */
  stroke(x0: number, y0: number, x1: number, y1: number, mode: "set" | "clear" = "set", tone: CatTone = "fur"): void {
    this.line(x0, y0, x1, y1, mode, tone);
    if (Math.abs(y1 - y0) >= Math.abs(x1 - x0)) this.line(x0 + 1, y0, x1 + 1, y1, mode, tone);
    else this.line(x0, y0 + 1, x1, y1 + 1, mode, tone);
  }

  polyline(points: ReadonlyArray<Point>, mode: "set" | "clear" = "set", tone: CatTone = "fur"): void {
    for (let i = 1; i < points.length; i += 1) {
      const a = points[i - 1];
      const b = points[i];
      if (a && b) this.line(a[0], a[1], b[0], b[1], mode, tone);
    }
  }

  ellipse(cx: number, cy: number, rx: number, ry: number, mode: Paint = "set", tone: CatTone = "fur"): void {
    const minX = Math.floor(cx - rx - 1);
    const maxX = Math.ceil(cx + rx + 1);
    const minY = Math.floor(cy - ry - 1);
    const maxY = Math.ceil(cy + ry + 1);
    const band = Math.min(0.9, Math.min(rx, ry) * 0.45);
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const nx = (x - cx) / Math.max(0.1, rx);
        const ny = (y - cy) / Math.max(0.1, ry);
        const q = Math.sqrt(nx * nx + ny * ny);
        if (mode === "outline") {
          if (Math.abs(q - 1) * Math.min(rx, ry) <= band) this.paint(x, y, "set", tone);
        } else if (q <= 1) {
          this.paint(x, y, mode, tone);
        }
      }
    }
  }

  /** Radial fur: spikes on the rim, one every `step` radians. */
  fur(cx: number, cy: number, rx: number, ry: number, len: number, step = 0.55): void {
    for (let a = 0; a < Math.PI * 2; a += step) {
      const nx = Math.cos(a);
      const ny = Math.sin(a);
      this.line(cx + nx * rx, cy + ny * ry, cx + nx * (rx + len), cy + ny * (ry + len));
    }
  }

  triangle(a: Point, b: Point, c: Point, mode: "set" | "clear" = "set", tone: CatTone = "fur"): void {
    const minX = Math.floor(Math.min(a[0], b[0], c[0]));
    const maxX = Math.ceil(Math.max(a[0], b[0], c[0]));
    const minY = Math.floor(Math.min(a[1], b[1], c[1]));
    const maxY = Math.ceil(Math.max(a[1], b[1], c[1]));
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(area) < 0.001) return;
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const w0 = ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / area;
        const w1 = ((c[0] - b[0]) * (y - b[1]) - (c[1] - b[1]) * (x - b[0])) / area;
        const w2 = ((a[0] - c[0]) * (y - c[1]) - (a[1] - c[1]) * (x - c[0])) / area;
        if (w0 >= -0.02 && w1 >= -0.02 && w2 >= -0.02) this.paint(x, y, mode, tone);
      }
    }
  }

  curve(a: Point, b: Point, c: Point, mode: "set" | "clear" = "set", tone: CatTone = "fur"): void {
    let prev: Point | undefined;
    for (let i = 0; i <= 24; i += 1) {
      const t = i / 24;
      const u = 1 - t;
      const p: Point = [
        u * u * a[0] + 2 * u * t * b[0] + t * t * c[0],
        u * u * a[1] + 2 * u * t * b[1] + t * t * c[1],
      ];
      if (prev) this.line(prev[0], prev[1], p[0], p[1], mode, tone);
      else this.paint(p[0], p[1], mode, tone);
      prev = p;
    }
  }

  /**
   * Render to `CAT_HEIGHT` lines plus the per-cell tone. A cell that mixes
   * several layers is assigned its majority layer; cleared dots are not ink.
   */
  render(): { lines: string[]; tones: CatTone[][] } {
    const lines: string[] = [];
    const tones: CatTone[][] = [];
    for (let row = 0; row < CAT_HEIGHT; row += 1) {
      let line = "";
      const rowTones: CatTone[] = [];
      for (let col = 0; col < CAT_WIDTH; col += 1) {
        const mask = this.cells[row * CAT_WIDTH + col] ?? 0;
        if (mask === 0) {
          line += " ";
          rowTones.push("fur");
          continue;
        }
        line += String.fromCodePoint(0x2800 + mask);
        let best = 0;
        let bestCount = -1;
        for (let t = 0; t < TONES.length; t += 1) {
          let count = 0;
          for (const [dx, dy, bit] of DOTS) {
            if ((mask & bit) === 0) continue;
            const index = (row * 4 + dy) * DOT_W + (col * 2 + dx);
            if (this.dotLayer[index] === t) count += 1;
          }
          if (count > bestCount) {
            bestCount = count;
            best = t;
          }
        }
        rowTones.push(TONES[best] ?? "fur");
      }
      const trimmed = line.replace(/\s+$/, "");
      lines.push(trimmed);
      rowTones.length = trimmed.length;
      tones.push(rowTones);
    }
    return { lines, tones };
  }

  renderLines(): string[] {
    return this.render().lines;
  }
}

function blink(tick: number): boolean {
  return tick > 0 && tick % 15 === 0;
}

type Ears = "up" | "perk" | "flat" | "droop" | "flop";
type Eyes = "open" | "wide" | "closed" | "narrow" | "scare";
type Mouth = "w" | "smile" | "flat" | "open" | "hiss" | "lick" | "none";

interface Face {
  eyes: Eyes;
  mouth: Mouth;
  whiskers?: boolean | "left" | "right";
}

/**
 * Ears for a filled head. The base sits on the skull surface, so the triangle
 * still has a 3-4 dot width where it emerges; the apex is clamped inside the
 * canvas because a clipped ear is a coordinate bug, not a rendering bug.
 */
function ears(c: BrailleCanvas, cx: number, cy: number, r: number, kind: Ears, tick: number): void {
  const ry = r * 0.9;
  const twitch = tick % 19 === 0 ? 1 : 0;
  for (const side of [-1, 1]) {
    const bx = cx + side * r * 0.55;
    const nx = Math.max(-0.94, Math.min(0.94, (bx - cx) / r));
    const surf = cy - ry * Math.sqrt(1 - nx * nx);
    let bw = 4.6;
    let baseY = surf + 1.2;
    let tipX = side * (bw * 0.3);
    let tipY = baseY - 5.2;
    if (kind === "perk") {
      baseY = surf + 1.4;
      tipY = baseY - 6.0 - twitch;
    } else if (kind === "flop") {
      bw = 4.2;
      baseY = surf + 1.6;
      tipX = side * (bw * 0.24);
      tipY = baseY - 3.4;
    } else if (kind === "flat") {
      bw = 4.4;
      baseY = surf + 2.0;
      tipX = side * (bw * 0.95);
      tipY = baseY - 1.8;
    } else if (kind === "droop") {
      bw = 4.0;
      baseY = surf + 1.4;
      tipX = side * (bw * 0.95);
      tipY = baseY + 2.4;
    }
    const apex = Math.max(0.4, Math.min(DOT_W - 1.4, bx + tipX));
    c.triangle([bx - bw / 2, baseY], [bx + bw / 2, baseY], [apex, tipY]);
  }
}

/**
 * A braille cell holds 2 x 4 dots and carries one tone, so a one-dot pupil
 * inside a filled head is invisible: it is the same ink, in the same cell, as
 * the fur around it. An eye therefore has to *own a cell*.
 *
 * `eyeBlock` clears the rest of the cell and stamps a 2 x 2 ink square in one
 * half (`open`), a 2 x 1 bar (`narrow`) or a single dark lid (`closed`). The
 * cleared remainder becomes the socket, so the eye reads as a bright block in
 * a dark hole instead of a hole.
 */
function eyeBlock(c: BrailleCanvas, px: number, py: number, kind: "open" | "narrow" | "closed"): void {
  const x = px % 2 === 0 ? px : px - 1; // align to the cell column
  const cellY = Math.floor(py / 4) * 4; // align to the cell row
  if (kind === "closed") {
    c.clear(x, cellY + 1);
    c.clear(x + 1, cellY + 1);
    return;
  }
  // Sit in the half of the cell closest to the requested eye line.
  const low = py % 4 >= 2;
  const top = kind === "open" ? (low ? cellY + 2 : cellY) : cellY;
  const rows = kind === "open" ? [top, top + 1] : [top];
  for (let dy = 0; dy < 4; dy += 1) {
    const y = cellY + dy;
    if (rows.includes(y)) continue;
    c.clear(x, y);
    c.clear(x + 1, y);
  }
  for (const y of rows) {
    c.set(x, y, "ink");
    c.set(x + 1, y, "ink");
  }
}

/**
 * Filled head with the face cleared out of it. Eyes are cleared sockets with
 * a cell-sized `ink` pupil stamped back, so they read as "bright block in a
 * dark hole" instead of holes. The mouth and nose stay cleared (negative
 * space): a one-dot nose cannot own a cell, so it would only read as fur.
 */
function head(
  c: BrailleCanvas,
  cx: number,
  cy: number,
  r: number,
  kind: Ears,
  face: Face,
  tick: number,
): void {
  const ry = r * 0.9;
  c.ellipse(cx, cy, r + 1.4, ry + 1.4, "clear"); // halo: keeps head off the body
  c.ellipse(cx, cy, r, ry);
  ears(c, cx, cy, r, kind, tick);

  const eyeY = cy - r * 0.32;
  const off = r * 0.46;
  const eyes = blink(tick) && (face.eyes === "open" || face.eyes === "wide") ? "closed" : face.eyes;

  for (const ex of [cx - off, cx + off]) {
    const kind = eyes === "closed" ? "closed" : eyes === "narrow" ? "narrow" : "open";
    eyeBlock(c, Math.round(ex), Math.round(eyeY), kind);
  }

  const noseY = cy + r * 0.18;
  const mouthY = cy + r * 0.4;
  c.clear(cx, noseY);

  if (face.mouth === "open") {
    for (const dy of [0, 1]) for (const dx of [-0.5, 0.5]) c.clear(cx + dx, mouthY + dy);
  } else if (face.mouth === "hiss") {
    for (const dy of [0, 1]) for (const dx of [-1, 0, 1]) c.clear(cx + dx, mouthY + dy);
  } else if (face.mouth === "w") {
    c.clear(cx - 1, mouthY);
    c.clear(cx + 1, mouthY);
    c.clear(cx, mouthY + 1);
  } else if (face.mouth === "smile") {
    c.clear(cx - 1, mouthY);
    c.clear(cx + 1, mouthY);
  } else if (face.mouth === "flat") {
    for (const dx of [-1, 0, 1]) c.clear(cx + dx, mouthY);
  } else if (face.mouth === "lick") {
    for (const dx of [-1, 0, 1]) c.clear(cx + dx, mouthY - 1);
  }

  // Three dots per side, never long enough to bridge head -> body.
  if (face.whiskers === true || face.whiskers === "left") {
    c.line(cx - r - 0.8, cy + ry * 0.15, cx - r - 2.2, cy + ry * 0.15 - 1.4);
  }
  if (face.whiskers === true || face.whiskers === "right") {
    c.line(cx + r + 0.8, cy + ry * 0.15, cx + r + 2.2, cy + ry * 0.15 - 1.4);
  }
}

/** Floor shadow: a dim ellipse under the figure, drawn before the body so the
 * paws overlap it and the cat reads as standing on something. */
function shadow(c: BrailleCanvas, cx: number, half: number): void {
  // Clamp to the canvas: a shadow is the one shape that can drift to the edge,
  // and a clipped dot is a coordinate bug, not a rendering bug.
  const room = Math.min(cx, DOT_W - 1 - cx);
  c.ellipse(cx, 29.6, Math.max(1, Math.min(half, room)), 1.1, "set", "shadow");
}

function drawZ(c: BrailleCanvas, x: number, y: number): void {
  c.polyline(
    [
      [x, y],
      [x + 2, y],
      [x, y + 2],
      [x + 2, y + 2],
    ],
    "set",
    "prop",
  );
}

function drawQuestion(c: BrailleCanvas, x: number, y: number): void {
  c.polyline(
    [
      [x, y],
      [x + 2, y],
      [x + 2, y + 1],
      [x + 1, y + 2],
    ],
    "set",
    "prop",
  );
  c.set(x + 1, y + 3.2, "prop");
}

function drawExclaim(c: BrailleCanvas, x: number, y: number): void {
  c.stroke(x, y, x, y + 3, "set", "prop");
  c.set(x, y + 4.2, "prop");
}

function drawSparkle(c: BrailleCanvas, x: number, y: number): void {
  c.set(x, y, "prop");
  c.set(x - 1, y, "prop");
  c.set(x + 1, y, "prop");
  c.set(x, y - 1, "prop");
  c.set(x, y + 1, "prop");
}

/** Yarn: a filled ball with one cleared highlight, plus a thread tail. */
function drawYarn(c: BrailleCanvas, x: number, y: number, r: number): void {
  c.ellipse(x, y, r, r, "set", "yarn");
  c.clear(x - r * 0.45, y - r * 0.45);
}

/** Bowl: single-dot rim, tapered sides, thick base, a two-dot food band inside
 * (two rows so the gold wins the cell against the violet rim above it). */
function drawBowl(c: BrailleCanvas, cx: number, top: number, half: number): void {
  const left = cx - half;
  const right = cx + half;
  c.line(left, top, right, top, "set", "bowl");
  c.line(left + 0.4, top + 0.2, left + 1.8, top + 4.0, "set", "bowl");
  c.line(left + 1.4, top + 0.2, left + 2.6, top + 4.0, "set", "bowl");
  c.line(right - 0.4, top + 0.2, right - 1.8, top + 4.0, "set", "bowl");
  c.line(right - 1.4, top + 0.2, right - 2.6, top + 4.0, "set", "bowl");
  c.line(left + 2.4, top + 4.0, right - 2.4, top + 4.0, "set", "bowl");
  c.line(left + 2.4, top + 4.8, right - 2.4, top + 4.8, "set", "bowl");
  c.line(left + 1.8, top + 1.4, right - 1.8, top + 1.4, "set", "prop");
  c.line(left + 1.8, top + 2.1, right - 1.8, top + 2.1, "set", "prop");
}

/**
 * idle — curled into a loaf: round back, head tucked low and turned left, tail
 * wrapped outside the silhouette, eyes shut, `z` drifting up.
 */
function drawIdle(c: BrailleCanvas, tick: number): void {
  const breath = Math.sin(tick * 0.3);
  const puff = Math.round(breath * 1.2);
  const awake = tick % 26 < 3;
  const sway = Math.round(Math.sin(tick * 0.55));

  shadow(c, 10.6, 6.5);
  c.ellipse(10.6, 17.2 + puff * 0.5, 6.0 + breath * 0.4, 5.6 + puff * 0.4); // back
  // Tail lives outside the back: right flank, then along the floor.
  c.curve([14.6, 12.2], [20.4, 18.2], [18.2, 24.6 + sway * 0.4]);
  c.curve([15.4, 13.0], [20.6, 18.6], [17.6, 25.4 + sway * 0.4]);
  c.curve([18.2, 24.6 + sway * 1.2], [16.2, 26.8 + sway], [14.0, 26.0]);

  head(
    c,
    5.8,
    23.8,
    4.4,
    "droop",
    { eyes: awake ? "narrow" : "closed", mouth: awake ? "w" : "flat" },
    tick,
  );

  c.stroke(2.4, 27.8, 4.8, 27.8); // forepaw under the chin

  const z = tick % 16;
  if (z < 11) drawZ(c, 13.8 + Math.floor(z / 8), 7.6 - Math.floor(z / 4));
}

/**
 * thinking — flat on the back: body along the floor, head to the left, three
 * paws up kicking a yarn ball that rolls a circle above them, tail flopped out.
 */
function drawThinking(c: BrailleCanvas, tick: number): void {
  const breath = Math.round(Math.sin(tick * 0.35) * 0.5);
  const bodyY = 25.0 + breath;
  const kick = [0, 1, 1, 0][tick % 4] ?? 0;

  shadow(c, 16.0, 6.5);
  c.ellipse(16.0, bodyY, 4.4, 2.8); // body stretched along the floor
  c.curve([19.6, bodyY - 2.0], [21.0, bodyY - 4.2], [19.4, bodyY - 6.2]); // tail up
  c.curve([20.2, bodyY + 1.6], [21.0, bodyY + 3.2], [18.8, bodyY + 4.0]); // tail on the floor
  c.curve([19.6, bodyY + 2.0], [20.2, bodyY + 3.4], [18.2, bodyY + 4.2]);

  // Three paws 3.4 dots apart: four 2-dot legs fuse into one bar at this width.
  const legs: ReadonlyArray<readonly [number, number]> = [
    [11.8, 6.2],
    [15.2, 7.4],
    [18.6, 6.2],
  ];
  for (let i = 0; i < legs.length; i += 1) {
    const leg = legs[i];
    if (!leg) continue;
    const up = i % 2 === 0 ? kick : 1 - kick;
    const topY = bodyY - 2.0 - leg[1] - up * 1.1;
    const topX = leg[0] + up * 0.6;
    c.stroke(leg[0], bodyY - 1.6, topX, topY);
    c.clear(topX, topY - 1.6); // paw pad: keeps the tip from reading as a spike
  }

  head(c, 5.6, 23.2, 4.6, "flop", { eyes: "narrow", mouth: "smile" }, tick);

  const angle = tick * 0.42;
  const yarnX = 15.4 + Math.cos(angle) * 3.2;
  const yarnY = 10.4 + Math.sin(angle) * 1.8;
  drawYarn(c, yarnX, yarnY, 2.1);
  c.line(yarnX, yarnY + 2, yarnX - 2.0, yarnY + 3.4, "set", "thread");

  if (tick % 12 < 6) drawQuestion(c, 1.6, 1.6);
}

/**
 * working — lapping at a floor bowl: head low on the left, haunch behind,
 * tongue from muzzle to rim, tail up on the right, food fleck by the rim.
 */
function drawWorking(c: BrailleCanvas, tick: number): void {
  const breath = Math.round(Math.sin(tick * 0.4) * 0.5);
  const lap = tick % 4 < 2;
  const sway = Math.round(Math.sin(tick * 0.5));

  shadow(c, 6.8, 4.6);
  shadow(c, 17.2, 3.8);
  c.ellipse(17.2, 20.8 + breath, 3.7, 4.4); // haunch
  c.curve([20.4, 17.0], [21.0, 13.2], [19.2 + sway * 0.8, 9.8]); // tail up
  c.curve([21.0, 17.6], [21.0, 13.6], [19.8, 10.4]);

  drawBowl(c, 6.8, 24.8, 4.4);

  const bob = lap ? 0 : 1;
  head(
    c,
    6.8,
    16.6 + bob,
    4.6,
    "up",
    // the right side faces the body: whiskers there would bridge the two masses
    { eyes: "narrow", mouth: "lick", whiskers: "left" },
    tick,
  );

  c.stroke(7.0, 20.0, 7.2, lap ? 24.0 : 24.6); // tongue, muzzle -> rim
  c.clear(7.2, 24.2);

  if (tick % 8 < 4) drawSparkle(c, 16.6, 4.6);
  c.set(1.2, 23.4 + (tick % 2) * 1.8, "prop"); // fleck, outside bowl and head
}

/** done — seated, tall ears, saucer eyes, `w` mouth, sparkles, tail up. */
function drawDone(c: BrailleCanvas, tick: number): void {
  const breath = Math.round(Math.sin(tick * 0.4) * 0.5);
  const press = tick % 2;
  const bodyY = 23.4 + breath;

  shadow(c, 11, 6.0);
  c.ellipse(11, bodyY, 5.4, 4.4);
  c.curve([15.8, bodyY + 2.2], [19.8, bodyY - 1.6], [18.4, bodyY - 6.0]);
  c.curve([16.4, bodyY + 1.6], [20.4, bodyY - 2.0], [19.0, bodyY - 6.4]);
  c.ellipse(8.2, 28.2 - press * 0.6, 1.7, 0.9);
  c.ellipse(13.8, 28.2 - (1 - press) * 0.6, 1.7, 0.9);

  head(c, 11, 12.2, 4.6, "up", { eyes: "wide", mouth: "w", whiskers: true }, tick);

  drawSparkle(c, 2.4, 6.2 + (tick % 3));
  drawSparkle(c, 18.6, 4.4 + (tick % 2));
  drawSparkle(c, 2.6, 14.6 + (tick % 2));
}

/**
 * error — startled: arched spiky back, flat ears, saucer eyes, hissing mouth,
 * zigzag tail trembling, one-dot jolt every fourth tick.
 */
function drawError(c: BrailleCanvas, tick: number): void {
  const shake = tick % 4 === 0 ? 1 : 0;
  const wig = tick % 2;
  const cx = 10.2 + shake;
  const cy = 21.8;
  const tx = cx + 4.6 + wig;

  shadow(c, 10.2, 6.5);

  // Puffed tail: double zigzag, kept clear of the right edge.
  c.polyline(
    [
      [tx, 23.2],
      [tx + 2.0, 20.4],
      [tx + 0.6, 17.6],
      [tx + 2.6, 14.8],
      [tx + 1.0, 12.0],
    ],
  );
  c.polyline(
    [
      [tx + 1.8, 23.2],
      [tx + 3.4, 20.4],
      [tx + 2.2, 17.6],
      [tx + 4.0, 14.8],
    ],
  );

  c.ellipse(cx, cy, 5.2, 3.6); // arched back
  c.fur(cx, cy, 5.2, 3.6, 2.0);
  c.stroke(cx - 3.4, cy + 2.8, cx - 3.8, cy + 6.6);
  c.stroke(cx - 0.2, cy + 3.2, cx - 0.4, cy + 6.4);
  c.stroke(cx + 3.0, cy + 2.8, cx + 3.4, cy + 6.6);

  head(c, cx - 5.2, 12.4, 4.4, "flat", { eyes: "scare", mouth: "hiss" }, tick);

  drawExclaim(c, 17.0, 1.0);
}

const ACTORS: Record<CatState, (c: BrailleCanvas, tick: number) => void> = {
  idle: drawIdle,
  thinking: drawThinking,
  working: drawWorking,
  done: drawDone,
  error: drawError,
};

export interface CatFrame {
  /** `CAT_HEIGHT` lines of braille, trailing blanks trimmed. */
  lines: string[];
  /** Dots painted outside the canvas; 0 for every pose today. */
  clipped: number;
}

/** One frame plus the numbers the preview harness asserts on. */
export function brailleFrameStats(state: CatState, tick: number): CatFrame {
  const c = new BrailleCanvas();
  (ACTORS[state] ?? drawIdle)(c, tick);
  return { lines: c.renderLines(), clipped: c.clipped };
}

/** One frame: `CAT_HEIGHT` lines of braille, trailing blanks trimmed. */
export function brailleFrame(state: CatState, tick: number): string[] {
  return brailleFrameStats(state, tick).lines;
}

export interface BrailleRichFrame {
  /** `CAT_HEIGHT` lines of braille, trailing blanks trimmed. */
  lines: string[];
  /** Per-cell tone, `tones[row].length === lines[row].length`. */
  tones: CatTone[][];
  clipped: number;
}

/** One frame with per-cell tone layers, for colored host rendering. */
export function brailleFrameRich(state: CatState, tick: number): BrailleRichFrame {
  const c = new BrailleCanvas();
  (ACTORS[state] ?? drawIdle)(c, tick);
  const { lines, tones } = c.render();
  return { lines, tones, clipped: c.clipped };
}
