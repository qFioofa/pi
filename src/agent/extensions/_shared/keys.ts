import { matchesKey } from "@earendil-works/pi-tui";

/** Cursor-up/down as a terminal sends them; overlays and lists match these. */
const UP = "\x1b[A";
const DOWN = "\x1b[B";

/**
 * Set while a floating window (lazygit, nvim) owns the keyboard. It lives on
 * `globalThis` because each extension is loaded as its own module graph, so a
 * module-level flag in this file would not be the same object in `pi-float`.
 */
const RAW_KEYS = Symbol.for("pi.raw-keys");

export function rawKeys(on: boolean): void {
  (globalThis as unknown as Record<symbol, boolean | undefined>)[RAW_KEYS] = on;
}

/** Whether a floating window currently owns the keyboard. */
export function rawKeysActive(): boolean {
  return Boolean((globalThis as unknown as Record<symbol, boolean | undefined>)[RAW_KEYS]);
}

/**
 * Global `ctrl+k` / `ctrl+j` → `↑` / `↓`.
 *
 * Registered once as a TUI input listener, so the rewrite happens before the
 * focused component (native selector, palette, overlay, prompt editor) sees the
 * key: every screen moves with both the arrows and the vi-style letters.
 * The trade-off is deliberate: `ctrl+k` no longer kills to end of line and
 * `ctrl+j` no longer inserts a newline — arrows took those keys over.
 *
 * A floating terminal window turns the alias off: inside nvim `ctrl+j` is a
 * newline and `ctrl+k` is a digraph, and neither should arrive as an arrow.
 */
export function arrowAlias(data: string): string | undefined {
  if (rawKeysActive()) return undefined;
  if (matchesKey(data, "ctrl+k")) return UP;
  if (matchesKey(data, "ctrl+j")) return DOWN;
  return undefined;
}
