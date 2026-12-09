#!/usr/bin/env node
/**
 * Frame preview + invariants for the tamagotchi cat.
 *
 *   node scripts/cat-preview.mts                 # braille, all states
 *   node scripts/cat-preview.mts idle error      # only these states
 *   node scripts/cat-preview.mts --tones         # + the 22x32 dot grid per layer
 *   node scripts/cat-preview.mts --ascii         # PI_GLYPHS=0 fallback art
 *   node scripts/cat-preview.mts --frames 12 --from 0
 *
 * `cat-art.ts` is pure geometry, so it imports straight into Node's type
 * stripper. The ASCII fallback lives in `cat.ts`, which imports the Pi glyph
 * probe; for the fallback preview the probe is stubbed to "no glyphs".
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { brailleFrame, brailleFrameRich, brailleFrameStats, CAT_HEIGHT, CAT_WIDTH, type CatState, type CatTone } from "../src/agent/extensions/_shared/cat-art.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const STATES: CatState[] = ["idle", "thinking", "working", "done", "error"];

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? undefined : argv[i + 1];
};
const ascii = argv.includes("--ascii");
const frames = Number(flag("frames") ?? 8);
const from = Number(flag("from") ?? 0);
const stack = argv.includes("--stack");
const json = argv.includes("--json");
const toneMap = argv.includes("--tones");
/** Ink budget (cells) from the skill: below ~20 is scattered, above ~54 is mush. */
const INK_MAX = 54;
/** Dot masks per cell, `[dx][dy]` — the inverse of `DOTS` in `cat-art.ts`. */
const DOT_BITS: ReadonlyArray<ReadonlyArray<number>> = [
  [0x01, 0x02, 0x04, 0x40],
  [0x08, 0x10, 0x20, 0x80],
];
const TONE_CHAR: Record<CatTone, string> = {
  fur: "#",
  ink: "I",
  shadow: ".",
  prop: "P",
  yarn: "Y",
  thread: "t",
  bowl: "B",
};

/** `--tones`: print the 22x32 dot grid, one letter per tone. */
function printDots(state: CatState, tick: number): void {
  const rich = brailleFrameRich(state, tick);
  console.log("  dots: # fur · I ink · . shadow · P prop · Y yarn · t thread · B bowl");
  for (let row = 0; row < CAT_HEIGHT; row += 1) {
    const line = rich.lines[row] ?? "";
    const rowTones = rich.tones[row] ?? [];
    for (let dy = 0; dy < 4; dy += 1) {
      let out = "";
      for (let col = 0; col < line.length; col += 1) {
        const raw = line.codePointAt(col) ?? 0x2800;
        const mask = raw >= 0x2800 && raw <= 0x28ff ? raw - 0x2800 : 0;
        for (let dx = 0; dx < 2; dx += 1) {
          const bit = DOT_BITS[dx]?.[dy] ?? 0;
          out += (mask & bit) === 0 ? " " : TONE_CHAR[rowTones[col] ?? "fur"];
        }
      }
      console.log(`  ${String(row * 4 + dy).padStart(2)} ${out}`);
    }
  }
}
const picked = argv.filter((a) => STATES.includes(a as CatState)) as CatState[];
const states = picked.length > 0 ? picked : STATES;

type FrameFn = (state: CatState, tick: number) => string[];

async function loadAscii(): Promise<FrameFn> {
  const source = fs.readFileSync(path.join(ROOT, "src/agent/extensions/_shared/cat.ts"), "utf8");
  const artPath = path.join(ROOT, "src/agent/extensions/_shared/cat-art.ts");
  const stubbed = source
    .replace(/^import \{ glyph \} from "\.\/glyphs\.ts";$/m, 'const glyph = () => "";')
    .replace(/\.\/cat-art\.ts/g, artPath);
  const file = path.join(os.tmpdir(), "pi-cat-ascii-probe.mts");
  fs.writeFileSync(file, stubbed);
  const mod = (await import(file)) as { catFrame: FrameFn };
  return mod.catFrame;
}

const frameFn: FrameFn = ascii ? await loadAscii() : brailleFrame;
const label = ascii ? "ascii (PI_GLYPHS=0)" : "braille";

let failures = 0;
const fail = (message: string) => {
  failures += 1;
  console.log(`  FAIL ${message}`);
};

if (json) {
  const dump: Record<string, string[][]> = {};
  for (const state of states) {
    dump[state] = Array.from({ length: frames }, (_, i) => frameFn(state, from + i));
  }
  console.log(JSON.stringify({ width: CAT_WIDTH, height: CAT_HEIGHT, frames: dump }));
  process.exit(0);
}

console.log(`cat frames — ${label}, ${CAT_WIDTH}x${CAT_HEIGHT} cells, ticks ${from}..${from + frames - 1}\n`);

for (const state of states) {
  const strip: string[][] = [];
  let inkMin = Number.POSITIVE_INFINITY;
  let inkMax = 0;

  for (let i = 0; i < frames; i += 1) {
    const tick = from + i;
    const frame = frameFn(state, tick);

    if (!ascii) {
      const { clipped } = brailleFrameStats(state, tick);
      if (clipped > 0) {
        fail(`${state}#${tick}: ${clipped} dot(s) painted outside the ${CAT_WIDTH * 2}x${CAT_HEIGHT * 4} canvas`);
      }
    }

    if (frame.length !== CAT_HEIGHT) fail(`${state}#${tick}: ${frame.length} rows, want ${CAT_HEIGHT}`);
    for (const [row, line] of frame.entries()) {
      if (/[\u0000-\u001f\u007f]/.test(line)) fail(`${state}#${tick} row ${row}: control character`);
      if (line.length > CAT_WIDTH) fail(`${state}#${tick} row ${row}: ${line.length} cells > ${CAT_WIDTH}`);
      if (line !== line.replace(/\s+$/, "")) fail(`${state}#${tick} row ${row}: trailing whitespace`);
      for (const cell of line) {
        const cp = cell.codePointAt(0) ?? 0;
        const braille = cp >= 0x2800 && cp <= 0x28ff;
        if (cp === 0x20) continue;
        if (!braille && !ascii) fail(`${state}#${tick} row ${row}: non-braille cell U+${cp.toString(16)}`);
      }
    }

    const ink = frame.join("").replace(/\s/g, "").length;
    inkMin = Math.min(inkMin, ink);
    inkMax = Math.max(inkMax, ink);
    strip.push(frame.map((line) => line.padEnd(CAT_WIDTH)));
  }

  const head = strip.map((_, i) => String(from + i).padEnd(CAT_WIDTH));

  // Motion check: a pose that never changes a cell reads as a frozen widget.
  let moved = 0;
  for (let i = 1; i < strip.length; i += 1) {
    const prev = strip[i - 1];
    const cur = strip[i];
    if (!prev || !cur) continue;
    let diff = 0;
    for (let row = 0; row < CAT_HEIGHT; row += 1) {
      const a = prev[row] ?? "";
      const b = cur[row] ?? "";
      for (let col = 0; col < CAT_WIDTH; col += 1) if (a[col] !== b[col]) diff += 1;
    }
    if (diff >= 2) moved += 1;
  }
  const steps = Math.max(0, strip.length - 1);
  // A short window always looks frozen (a sleeping pose moves every few ticks),
  // so the check only applies once there are enough steps to judge.
  if (steps >= 4 && moved === 0) {
    fail(`${state}: frozen — no cell changed over ${strip.length} frames`);
  }
  if (!ascii && inkMax > INK_MAX) {
    fail(`${state}: ink ${inkMax} cells > ${INK_MAX} (reads as mush)`);
  }
  console.log(`${state} · ink ${inkMin}..${inkMax} cells · moved ${moved}/${steps}`);
  if (toneMap && !ascii) printDots(state, from);
  if (stack) {
    for (const [i, frame] of strip.entries()) {
      console.log(`  tick ${from + i}  ┌${"─".repeat(CAT_WIDTH)}┐`);
      for (const line of frame) console.log(`  ${" ".repeat(9)}│${line}│`);
      console.log(`  ${" ".repeat(9)}└${"─".repeat(CAT_WIDTH)}┘`);
    }
  } else {
    for (let row = 0; row < CAT_HEIGHT; row += 1) {
      console.log(`  ${strip.map((frame) => frame[row]).join("│")}`);
    }
    console.log(`  ${head.join("│")}`);
  }
  console.log("");
}

console.log(failures === 0 ? "ok — no invariant violations" : `${failures} invariant violation(s)`);
process.exit(failures === 0 ? 0 : 1);
