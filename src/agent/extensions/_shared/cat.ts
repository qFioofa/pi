import { glyph } from "./glyphs.ts";
import {
  brailleFrame,
  brailleFrameRich,
  CAT_HEIGHT,
  CAT_WIDTH,
  type CatState,
  type CatTone,
} from "./cat-art.ts";

export type { CatState, CatTone };
export { CAT_HEIGHT, CAT_WIDTH };

const W = CAT_WIDTH;
const H = CAT_HEIGHT;

function ch(unicode: string, ascii: string): string {
  return glyph(unicode) || ascii;
}

const MARK = {
  star: ch("✷", "*"),
  spark: ch("✦", "*"),
  check: ch("✓", "v"),
  bad: ch("×", "x"),
};

const BRAILLE = glyph("⣿") === "⣿";

/**
 * ASCII fallback, `PI_GLYPHS=0`: the same five poses in cell characters, laid
 * out on the same bands as `cat-art.ts` (props rows 0-1, head rows 2-4, body
 * rows 4-7) so the two paths read as one cat. Each row is exactly `CAT_WIDTH`
 * cells and is padded/sliced on use, so a typo can never shift the layout.
 */
const ASCII: Record<CatState, string[]> = {
  // Curled loaf, asleep: head turned left, tail curled round the right flank.
  idle: [
    "           ",
    "           ",
    "   .---.   ",
    "  /     \\  ",
    " | (- -) | ",
    " |  \\_/  | ",
    "  \\     /) ",
    "   '---'   ",
  ],
  // On the back: head left, three paws up, yarn ball above, tail on the floor.
  thinking: [
    "           ",
    "     (o)   ",
    "   | | |   ",
    " ,'| | |   ",
    "( o )|   ) ",
    " '--'---'  ",
    "  '-----'  ",
    "   '---'   ",
  ],
  // Lapping: head low on the left, muzzle to the rim, rump and tail right.
  working: [
    "        " + MARK.spark + "  ",
    " /\\_/\\  (  ",
    " (o o)  |  ",
    "  >v<  /   ",
    "   |  (    ",
    " .____.)   ",
    " |_~~_|    ",
    "  '--'     ",
  ],
  // Seated, pleased: tall ears, saucer eyes, `w` mouth, sparkles, front feet.
  done: [
    "  " + MARK.spark + "    " + MARK.spark + "   ",
    "  /\\_/\\    ",
    " ( o o )   ",
    "  > w <    ",
    " /|   |\\   ",
    "  |___|    ",
    "  /   \\    ",
    " (_) (_)   ",
  ],
  // Bristled: flat ears, saucer eyes, hiss, arched spiky back, zigzag tail.
  error: [
    "         ( ",
    " /_\\  /\\ ( ",
    "( " + MARK.bad + "   " + MARK.bad + " )  ",
    " <  ^  >   ",
    "/\\/\\/\\/\\/\\ ",
    "\\/\\/\\/\\/\\/ ",
    " |  |  |   ",
    "  " + MARK.bad + "     " + MARK.bad + " ",
  ],
};

function asciiFrame(state: CatState, tick: number): string[] {
  const rows = ASCII[state] ?? ASCII.idle;
  const grid = rows.slice(0, H).map((row) => [...row.padEnd(W, " ").slice(0, W)]);
  while (grid.length < H) grid.push(Array.from({ length: W }, () => " "));

  const set = (row: number, col: number, value: string) => {
    if (row < 0 || row >= H || col < 0 || col >= W) return;
    const line = grid[row];
    if (line) line[col] = value;
  };

  if (state === "idle") {
    // Wakes for three ticks every cycle, then shuts the eyes again.
    if (tick % 26 < 3) {
      set(4, 4, "o");
      set(4, 6, "o");
    }
    // `z` drifts up-right, the same path the braille pose draws.
    const z = Math.floor((tick % 12) / 4);
    set(1, 6 + z, "z");
    set(0, 7 + z, "z");
  }

  if (state === "thinking") {
    // Leg tips alternate between straight and splayed.
    const kick = tick % 2 === 0;
    set(2, 3, kick ? "|" : "/");
    set(2, 7, kick ? "|" : "\\");
    // The yarn ball rolls one cell sideways and back.
    const bob = tick % 6 < 3 ? 0 : 1;
    set(1, 5, " ");
    set(1, 6, " ");
    set(1, 7, " ");
    set(1, 5 + bob, "(");
    set(1, 6 + bob, "o");
    set(1, 7 + bob, ")");
    set(0, 1, tick % 12 < 6 ? "?" : " ");
  }

  if (state === "working") {
    // Tongue flicks into the bowl; the tail tip sways with it.
    const sw = tick % 4 < 2 ? 0 : 1;
    set(4, 3, sw === 0 ? "|" : " ");
    set(2, 8, " ");
    set(2, 8 + sw, "|");
    if (tick % 8 < 4) set(0, 8, MARK.spark);
  }

  if (state === "done") {
    set(0, 4, tick % 2 === 0 ? MARK.check : " ");
    set(7, 10, tick % 3 === 1 ? MARK.star : " ");
  }

  if (state === "error") {
    set(0, 2, tick % 4 < 2 ? "!" : " ");
    set(0, 9, tick % 2 === 0 ? "(" : ")"); // puffed tail trembles
  }

  return grid.map((row) => row.join("").replace(/\s+$/, ""));
}

/**
 * Tamagotchi cat: 11x8 cells. Braille gives a 22x32 dot canvas, so every pose
 * is drawn as geometry in `cat-art.ts`: curled loaf, yarn played with from the
 * back, bowl lapping, a happy seated mark and a bristled scare. `PI_GLYPHS=0`
 * falls back to the cell-character art above.
 */
export function catFrame(state: CatState, tick: number): string[] {
  return BRAILLE ? brailleFrame(state, tick) : asciiFrame(state, tick);
}

export interface CatRichFrame {
  lines: string[];
  /** Per-cell tone. The ASCII fallback is single-tone: it has no layers. */
  tones: CatTone[][];
}

/** Frame plus per-cell tone layers, so the rail can color the eyes, props and
 * shadow separately from the fur. */
export function catFrameRich(state: CatState, tick: number): CatRichFrame {
  if (BRAILLE) return brailleFrameRich(state, tick);
  const lines = asciiFrame(state, tick);
  return { lines, tones: lines.map((line) => Array<CatTone>(line.length).fill("fur")) };
}
