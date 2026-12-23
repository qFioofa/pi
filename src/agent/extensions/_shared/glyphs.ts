import { execFileSync } from "node:child_process";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { parseColor } from "@earendil-works/pi-tui";
import { OC } from "./opencode.ts";

export const CRIMSON = parseColor(OC.accent);
export const INK = parseColor("#0a0a0a");

type GlyphRanges = Array<[number, number]>;

const FONT_CHARSET: GlyphRanges | null = (() => {
  // Glyphs are on unless explicitly disabled. `PI_GLYPHS=auto` opts into the
  // font probe below, for terminals that do not fall back to a font with the
  // symbol and would otherwise show a placeholder box.
  const flag = (process.env.PI_GLYPHS ?? "1").toLowerCase();
  if (flag === "0" || flag === "off" || flag === "none") return [];
  if (flag !== "auto") return null;
  try {
    const out = execFileSync("fc-match", ["-f", "%{charset}", "monospace"], {
      encoding: "utf8",
      timeout: 1500,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const ranges: GlyphRanges = [];
    for (const token of out.trim().split(/\s+/)) {
      const [startHex, endHex] = token.split("-");
      const start = parseInt(startHex, 16);
      const end = parseInt(endHex ?? startHex, 16);
      if (Number.isFinite(start) && Number.isFinite(end)) ranges.push([start, end]);
    }
    return ranges.length > 0 ? ranges : [];
  } catch {
    return [];
  }
})();

export function glyph(value: string): string {
  if (FONT_CHARSET === null) return value;
  const cp = value.codePointAt(0);
  if (cp === undefined) return "";
  return FONT_CHARSET.some(([start, end]) => cp >= start && cp <= end) ? value : "";
}

export function tag(mark: string, label: string): string {
  return mark ? `${mark} ${label}` : label;
}

export const G = {
  flow: glyph("◆"),
  chat: glyph("◈"),
  quick: glyph("⚡"),
  project: glyph("⌂"),
  model: glyph("◎"),
  mcp: glyph("↪"),
  categories: glyph("☰"),
  menu: glyph("⌘"),
  status: glyph("●"),
  context: glyph("◔"),
  thinking: glyph("◌"),
  cost: glyph("◇"),
  cog: glyph("✦"),
  skill: glyph("⌁"),
  copy: glyph("⧉") || glyph("⎘"),
  branch: glyph("↪"),
  msgs: glyph("▸"),
  you: glyph("→"),
  ai: glyph("←"),
  next: glyph("⇥"),
  enter: glyph("⏎"),
  back: glyph("↩"),
  forward: glyph("→"),
  on: glyph("●"),
  off: glyph("○"),
  check: glyph("✓"),
  cross: glyph("✕"),
  up: glyph("↑"),
  down: glyph("↓"),
  bullet: glyph("▸"),
  marker: glyph("▶"),
  dot: glyph("·"),
  dash: glyph("┄"),
  line: glyph("│"),
  spine: glyph("┆") || glyph("│") || "|",
  arrow: glyph("→"),
  // Whole-task clock: one prompt → `agent_end`, not the per-turn stopwatch.
  sum: glyph("Σ"),
};

export function accent(theme: Theme, value: string): string {
  return theme.style(value, { fg: CRIMSON, bold: true });
}

export function cursorMark(theme: Theme, selected: boolean): string {
  if (!G.marker) return "";
  return selected ? theme.style(`${G.marker} `, { fg: CRIMSON, bold: true }) : "  ";
}
