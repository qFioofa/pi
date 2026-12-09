export type ClockState = "idle" | "thinking" | "working" | "success" | "error";

const CENTER_R = 4;
const CENTER_C = 7;
const WIDTH = 15;

const BASE = [
  "   (o)   (o)   ",
  "  .---------.  ",
  "  /         \\  ",
  "  |  o   o  |  ",
  "  |         |  ",
  "  |         |  ",
  "   \\       /   ",
  "  '---------'  ",
  "    /|   |\\    ",
  "   / |   | \\   ",
  "   ( )   ( )   ",
];

const PROTECTED = new Set([".", "\\", "/", "|", "'", "-", "o"]);
const BASE_MASK = BASE.map((line) => [...line].map((char) => PROTECTED.has(char)));

function handCells(direction: number, length: number): Array<[number, number, string]> {
  const angle = (direction * Math.PI) / 6;
  const cells: Array<[number, number, string]> = [];
  let previousRow = CENTER_R;
  let previousCol = CENTER_C;
  for (let step = 1; step <= length; step += 1) {
    const row = CENTER_R - Math.round(Math.cos(angle) * step);
    const col = CENTER_C + Math.round(Math.sin(angle) * step);
    if (row < 1 || row > 9 || col < 2 || col > 12) break;
    const dRow = row - previousRow;
    const dCol = col - previousCol;
    let char: string;
    if (Math.abs(dRow) > Math.abs(dCol)) char = "|";
    else if (Math.abs(dCol) > Math.abs(dRow)) char = "-";
    else char = (dRow < 0 && dCol > 0) || (dRow > 0 && dCol < 0) ? "/" : "\\";
    cells.push([row, col, char]);
    previousRow = row;
    previousCol = col;
  }
  return cells;
}

function drawHand(grid: string[][], cells: Array<[number, number, string]>): void {
  for (const [row, col, char] of cells) {
    if (BASE_MASK[row]?.[col]) continue;
    grid[row][col] = char;
  }
}

function handDirection(state: ClockState, tick: number, hand: "minute" | "hour"): number {
  if (state === "success") return 0;
  if (state === "error") return ((hand === "minute" ? 4 : 8) + (tick % 2)) % 12;
  if (state === "working") return hand === "minute" ? (tick * 3) % 12 : tick % 12;
  if (state === "thinking") return Math.floor(tick / (hand === "minute" ? 6 : 72)) % 12;
  return Math.floor(tick / (hand === "minute" ? 4 : 48)) % 12;
}

export function clockFrame(state: ClockState, tick: number): string[] {
  const grid = BASE.map((line) => line.split(""));
  drawHand(grid, handCells(handDirection(state, tick, "hour"), 2));
  drawHand(grid, handCells(handDirection(state, tick, "minute"), 3));
  grid[CENTER_R][CENTER_C] = "*";

  const set = (row: number, col: number, char: string) => {
    if (row >= 0 && row < grid.length && col >= 0 && col < WIDTH) grid[row][col] = char;
  };

  if (state === "idle" && tick % 16 === 0) {
    set(3, 5, "-");
    set(3, 9, "-");
  }
  if (state === "thinking") {
    set(3, 5, "^");
    set(3, 9, "^");
    set(0, 0, ".");
    set(0, 1, ".");
    set(0, 2, ".");
    set(1, 14, "?");
    set(2, 14, "?");
  }
  if (state === "working") {
    set(3, 5, "o");
    set(3, 9, "o");
    set(1, 14, ".");
    set(2, 14, "~");
    set(3, 14, "~");
  }
  if (state === "success") {
    set(3, 5, "^");
    set(3, 9, "^");
    set(0, 1, "*");
    set(4, 14, "*");
    set(8, 14, "*");
  }
  if (state === "error") {
    set(3, 5, "x");
    set(3, 9, "x");
    set(1, 14, "!");
    set(2, 14, "!");
  }
  if (state === "working" && tick % 2 === 0) {
    grid[9] = "   / |   | \\   ".split("");
  }
  return grid.map((line) => line.join(""));
}
