import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  parseColor,
  truncateToWidth,
  visibleWidth,
  type Color,
} from "@earendil-works/pi-tui";

/**
 * TUI palette — generated from the opencode theme by `scripts/theme-sync.mjs`
 * (`_shared/palette.ts`) and re-exported here with the helpers that consume it,
 * so callers keep importing `OC`/`oc` from one place.
 */
import { OC, type OcColor } from "./palette.ts";

export { OC };
export type { OcColor };

export function oc(name: OcColor): Color {
  return parseColor(OC[name]);
}

/** Pad or clip a styled line to exactly `width` terminal columns. */
export function fit(value: string, width: number): string {
  const limit = Math.max(0, width);
  if (limit === 0) return "";
  const clipped = truncateToWidth(value, limit, "…", true);
  return clipped + " ".repeat(Math.max(0, limit - visibleWidth(clipped)));
}

/** `session ──────────` section rule: lowercase, muted, hairline border. */
export function heading(theme: Theme, label: string, width: number, color: OcColor = "muted"): string {
  const limit = Math.max(0, width);
  if (limit === 0) return "";
  const text = truncateToWidth(label.toLowerCase(), Math.max(1, limit - 2), "…");
  if (!text) return theme.style("─".repeat(limit), { fg: oc("border") });
  const rest = Math.max(0, limit - visibleWidth(text) - 1);
  const out = `${theme.style(text, { fg: oc(color) })} ${theme.style("─".repeat(rest), { fg: oc("border") })}`;
  return truncateToWidth(out, limit, "…", true);
}

/** `mode    build` — muted label column, plain value, optional tone and clip width. */
export function kv(
  theme: Theme,
  label: string,
  value: string,
  color?: Color,
  width?: number,
  labelWidth = 7,
): string {
  const key = theme.style(label.padEnd(labelWidth), { fg: oc("muted") });
  const room = width == null ? undefined : Math.max(1, width - labelWidth - 1);
  const shown = room == null ? value : truncateToWidth(value, room, "…", true);
  const val = color ? theme.style(shown, { fg: color }) : theme.fg("text", shown);
  const out = `${key} ${val}`;
  return width == null ? out : truncateToWidth(out, Math.max(1, width), "…", true);
}

export function dot(theme: Theme, on: boolean, color: OcColor = "green"): string {
  return theme.style("●", { fg: on ? oc(color) : oc("dim") });
}

export interface RailItem {
  index: string;
  label: string;
  detail?: string;
  active?: boolean;
  enabled?: boolean;
}

export function railRow(theme: Theme, item: RailItem, width: number): string {
  const bar = item.active ? theme.style("▏", { fg: oc("accent"), bold: true }) : " ";
  const index = theme.style(item.index.padStart(2), { fg: item.active ? oc("accent") : oc("dim") });
  const label = theme.style(item.label, {
    fg: item.enabled === false ? oc("dim") : item.active ? oc("accent") : oc("text"),
    bold: Boolean(item.active),
  });
  const left = `${bar}${index} ${label}`;
  const detail = item.detail ? theme.style(item.detail, { fg: oc("muted") }) : "";
  const room = Math.max(0, width - visibleWidth(left) - visibleWidth(detail));
  return fit(`${left}${room > 0 ? " ".repeat(room) : ""}${detail}`, width);
}

export interface Hint {
  key: string;
  label: string;
}

/** `⏎ send · ctrl+space cmds · tab plan` — replaces the removed footer. */
export function hintRow(theme: Theme, width: number, hints: Hint[]): string {
  const sep = theme.style(" · ", { fg: oc("dim") });
  const parts = hints.map(
    ({ key, label }) => `${theme.style(key, { fg: oc("muted") })} ${theme.style(label, { fg: oc("dim") })}`,
  );
  return fit(` ${parts.join(sep)}`, width);
}
