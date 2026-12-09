import { glyph } from "./glyphs.ts";

export type EngineerState = "idle" | "thinking" | "working" | "success" | "error";

type Mark = "flow" | "thinking" | "cog" | "check" | "cross";
type Tone = "accent" | "mdLink" | "warning" | "success" | "error";

export const ENGINEER_WIDTH = 15;
const W = ENGINEER_WIDTH;
const H = 11;

/**
 * Unicode glyph with an ASCII fallback, so a monospace font that lacks the
 * symbol still keeps the cell one column wide.
 */
function ch(unicode: string, ascii: string): string {
  return glyph(unicode) || ascii;
}

const C = {
  fill: ch("▓", "#"),
  empty: ch("░", "."),
  warn: ch("⚠", "!"),
  note: ch("♪", "n"),
  spark: ch("✷", "*"),
  dead: ch("×", "x"),
  check: ch("✓", "v"),
  cog: ch("✦", "+"),
};

export const ENGINEER_META: Record<EngineerState, { label: string; mark: Mark; tone: Tone }> = {
  idle: { label: "ranch relaxo", mark: "flow", tone: "accent" },
  thinking: { label: "building dispenser", mark: "thinking", tone: "mdLink" },
  working: { label: "wrench time", mark: "cog", tone: "warning" },
  success: { label: "sentry up!", mark: "check", tone: "success" },
  error: { label: "sapper on sentry", mark: "cross", tone: "error" },
};

// Hard hat, goggles, moustache: 9 columns wide, 7 rows tall.
const GUY = [
  "   ___   ",
  " _/   \\_ ",
  " |     | ",
  " |     | ",
  " '-----' ",
  " /|   |\\ ",
  "  |   |  ",
];

const DISPENSER = [" .-. ", "/+ +\\", "|   |", "'---'", " | | "];
const SENTRY = [" .-.  ", "|o |=>", "'---' ", " | |  "];

function guy(eyes: string, mouth: string): string[] {
  const rows = GUY.map((row) => [...row]);
  for (let i = 0; i < 3; i += 1) {
    rows[2][3 + i] = eyes[i] ?? " ";
    rows[3][3 + i] = mouth[i] ?? " ";
  }
  return rows.map((row) => row.join(""));
}

/** Copy `sprite` into a blank canvas at (top, left). */
function place(sprite: string[], left: number, top = 0): string[] {
  const rows: string[] = [];
  for (let row = 0; row < H; row += 1) {
    const source = sprite[row - top];
    if (!source) {
      rows.push("");
      continue;
    }
    const cells = new Array<string>(left).fill(" ");
    [...source].forEach((char, index) => {
      cells[left + index] = char;
    });
    rows.push(cells.join(""));
  }
  return rows;
}

/** Pad a partial layout to the full canvas height. */
function canvas(rows: string[]): string[] {
  return Array.from({ length: H }, (_, row) => rows[row] ?? "");
}

/** Draw `prop` over `base` at (top, left); spaces in the prop are transparent. */
function overlay(base: string[], prop: string[], left: number, top: number): string[] {
  return base.map((line, row) => {
    const source = prop[row - top];
    if (!source) return line;
    const cells = [...line.padEnd(left + source.length, " ")];
    [...source].forEach((char, index) => {
      if (char !== " ") cells[left + index] = char;
    });
    return cells.join("");
  });
}

// Rancho Relaxo: goggles down, can on the belly, chair tipped back.
const IDLE = place(guy("o o", "---"), 3, 1);
IDLE[0] = "  z           z";
IDLE[5] = "   _'-----'_";
IDLE[7] = "    | (o) |";
IDLE[8] = "    |_____|";
IDLE[9] = "     || ||";
IDLE[10] = "   __||_||__";

const BASE: Record<EngineerState, string[]> = {
  idle: IDLE,
  thinking: canvas([...overlay(guy("o o", "---"), DISPENSER, 9, 3), "", "  [......]"]),
  working: canvas(overlay(guy("o o", "---"), SENTRY, 9, 3)),
  success: canvas([...overlay(guy("^ ^", "---"), SENTRY, 9, 3), "", "  *   *   *"]),
  error: canvas([
    ...overlay(guy(`${C.dead} ${C.dead}`, "---"), SENTRY, 9, 3),
    "",
    "  [.....]",
    "  <o_o)=i",
  ]),
};

export function engineerFrame(state: EngineerState, tick: number): string[] {
  const grid = Array.from({ length: H }, (_, row) => {
    const line = BASE[state][row] ?? "";
    return [...line.padEnd(W, " ").slice(0, W)];
  });

  const set = (row: number, col: number, value: string) => {
    if (row < 0 || row >= H || col < 0 || col >= W) return;
    grid[row][col] = value;
  };

  if (state === "idle") {
    // "z" drift over the chair
    const drift = tick % 4 < 2;
    set(0, drift ? 2 : 3, "z");
    set(0, drift ? 3 : 2, " ");
    set(0, drift ? 14 : 13, "z");
    set(0, drift ? 13 : 14, " ");
    set(0, 8, tick % 8 === 0 ? "z" : " ");
    // fizz in the can
    set(7, 7, tick % 4 < 2 ? "o" : "~");
    // blink behind the goggles
    set(3, 6, tick % 12 === 0 ? "-" : "o");
    set(3, 8, tick % 12 === 0 ? "-" : "o");
    // slow breathing
    for (let i = 0; i < 3; i += 1) set(4, 6 + i, tick % 6 < 3 ? "-" : "=");
  }

  if (state === "thinking") {
    // arm swings against the dispenser
    set(5, 7, tick % 4 < 2 ? "\\" : "/");
    // status light on the build
    const glow = tick % 4 < 2;
    set(4, 10, glow ? "+" : "-");
    set(4, 12, glow ? "+" : "-");
    // sparks
    set(2, 11, tick % 2 === 0 ? C.spark : " ");
    set(2, 12, tick % 2 === 0 ? " " : C.spark);
    // build progress
    const filled = Math.min(6, Math.floor((tick % 14) / 2));
    for (let i = 0; i < 6; i += 1) set(8, 3 + i, i < filled ? C.fill : C.empty);
  }

  if (state === "working") {
    set(5, 7, tick % 2 === 0 ? "\\" : "/");
    // sparks off the wrench, muzzle flash
    set(2, 11, tick % 2 === 0 ? C.spark : " ");
    set(2, 12, tick % 2 === 0 ? " " : C.spark);
    set(2, 14, tick % 3 === 0 ? C.spark : " ");
    // whistling
    set(1, 13, tick % 4 < 2 ? C.note : " ");
  }

  if (state === "success") {
    set(2, 11, tick % 2 === 0 ? "!" : C.check);
    set(8, 2, tick % 3 === 0 ? C.spark : " ");
    set(8, 6, tick % 3 === 1 ? C.check : C.spark);
    set(8, 10, tick % 3 === 2 ? C.cog : C.spark);
    set(2, 14, tick % 2 === 0 ? C.spark : " ");
  }

  if (state === "error") {
    // health bar drains while the sapper eats the turret
    const hp = 5 - Math.floor((tick % 12) / 2);
    for (let i = 0; i < 5; i += 1) set(8, 3 + i, i < hp ? C.fill : C.empty);
    // sapper bug crawling on the sentry
    set(2, 11, tick % 2 === 0 ? C.spark : "+");
    // smoke and the warning blink
    set(2, 13, tick % 4 < 2 ? "~" : " ");
    set(2, 14, tick % 4 >= 2 ? "~" : " ");
    set(2, 9, tick % 2 === 0 ? C.warn : " ");
    // spy cigar puffs
    set(9, 9, tick % 3 === 0 ? "." : " ");
  }

  return grid.map((row) => row.join("").replace(/\s+$/, ""));
}
