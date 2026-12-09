import { mixColors, type Color } from "@earendil-works/pi-tui";
import { glyph } from "./glyphs.ts";
import { oc, type OcColor } from "./opencode.ts";

/**
 * Context budget: the absolute auto-compaction point. Everything the board
 * shows about context — the `◔` chip, the sidebar `ctx` cell, the header card
 * and the `pi-compact` guard — is measured against it, so the colour and the
 * compaction always agree.
 */
export const CTX_COMPACT_AT = 300_000;

/** On a window smaller than `CTX_COMPACT_AT / CTX_WINDOW_SHARE`, compact earlier. */
const CTX_WINDOW_SHARE = 0.6;

/** Structural subset of `ctx.getContextUsage()`; keeps this module testable. */
export interface ContextUsageLike {
  tokens: number | null;
  contextWindow: number;
}

/**
 * Where compaction starts for a given model: 300k normally, or 60% of the
 * window when the window is smaller than 500k (so a 128k model compacts at
 * 77k instead of flooding, and never thrashes at the window edge).
 */
export function compactAt(contextWindow?: number | null): number {
  if (contextWindow == null || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return CTX_COMPACT_AT;
  }
  return Math.max(1, Math.min(CTX_COMPACT_AT, Math.round(contextWindow * CTX_WINDOW_SHARE)));
}

/**
 * Pressure ramp over the share of the compaction budget. With the 300k budget
 * the steps land on 50k / 100k / 150k / 200k / 250k; a smaller window scales
 * them down with it instead of turning red at 2% of the window.
 */
const CTX_RAMP: ReadonlyArray<readonly [number, OcColor]> = [
  [0, "green"],
  [0.5, "yellow"],
  [5 / 6, "red"],
];

/** Green → yellow → red tone for the context readouts. */
export function ctxTone(usage?: ContextUsageLike | null): Color {
  const tokens = usage?.tokens;
  if (tokens == null || !Number.isFinite(tokens)) return oc("muted");
  const ratio = Math.max(0, Math.min(1, tokens / compactAt(usage?.contextWindow)));
  let index = 0;
  while (index < CTX_RAMP.length - 2 && ratio >= CTX_RAMP[index + 1][0]) index += 1;
  const [start, from] = CTX_RAMP[index];
  const [end, to] = CTX_RAMP[Math.min(index + 1, CTX_RAMP.length - 1)];
  if (ratio <= start) return oc(from);
  if (ratio >= end) return oc(to);
  return mixColors(oc(from), oc(to), (ratio - start) / (end - start));
}

/** Share of the compaction budget in percent; 100 only once the budget is spent. */
export function ctxShare(usage?: ContextUsageLike | null): number | null {
  const tokens = usage?.tokens;
  if (tokens == null || !Number.isFinite(tokens)) return null;
  const ratio = Math.max(0, tokens) / compactAt(usage?.contextWindow);
  if (ratio >= 1) return 100;
  return Math.min(99, Math.round(ratio * 100));
}

const METER_FILLED = glyph("▰") || "#";
const METER_EMPTY = glyph("▱") || "-";

/**
 * `▰▰▰▱▱▱▱▱` — the same pressure ramp as `ctxTone`, drawn as cells so the fill
 * level reads at a glance instead of being decoded from a percentage. One cell
 * lights up as soon as any token is spent; only 0 stays empty.
 */
export function ctxMeter(usage?: ContextUsageLike | null, cells = 8): string | null {
  const tokens = usage?.tokens;
  if (tokens == null || !Number.isFinite(tokens)) return null;
  const width = Math.max(1, Math.round(cells));
  const ratio = Math.max(0, Math.min(1, tokens / compactAt(usage?.contextWindow)));
  const filled = ratio > 0 ? Math.max(1, Math.round(ratio * width)) : 0;
  return METER_FILLED.repeat(filled) + METER_EMPTY.repeat(width - filled);
}
