import { matchesKey } from "@earendil-works/pi-tui";

/** Cursor-up/down as a terminal sends them; overlays and lists match these. */
const UP = "\x1b[A";
const DOWN = "\x1b[B";

/**
 * Global `ctrl+k` / `ctrl+j` → `↑` / `↓`.
 *
 * Registered once as a TUI input listener, so the rewrite happens before the
 * focused component (native selector, palette, overlay, prompt editor) sees the
 * key: every screen moves with both the arrows and the vi-style letters.
 * The trade-off is deliberate: `ctrl+k` no longer kills to end of line and
 * `ctrl+j` no longer inserts a newline — arrows took those keys over.
 */
export function arrowAlias(data: string): string | undefined {
  if (matchesKey(data, "ctrl+k")) return UP;
  if (matchesKey(data, "ctrl+j")) return DOWN;
  return undefined;
}
