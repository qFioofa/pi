import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, visibleWidth, type KeyId } from "@earendil-works/pi-tui";
import { CRIMSON, G, accent, tag } from "./glyphs.ts";
import { cardLines } from "./overlay.ts";

export interface LeaderAction {
  /** two-key sequence, nVim `<leader>xy` → `xy` */
  keys: string;
  label: string;
  hint?: string;
  run(ctx: ExtensionContext): Promise<void> | void;
}

const REGISTRY_KEY = Symbol.for("pi.leader.actions");

const ACTIONS: LeaderAction[] = ((
  globalThis as unknown as Record<symbol, LeaderAction[] | undefined>
)[REGISTRY_KEY] ??= []);

const GROUP_LABELS: Record<string, string> = {
  f: "Find / History",
  g: "Graph / Goto",
  i: "AI / Agents",
  m: "Mode / Trim",
  t: "Toggle",
  u: "UI / Panels",
  w: "Workspace / Web",
  y: "Yank / Copy",
};

export function leaderGroupLabel(prefix: string): string {
  return GROUP_LABELS[prefix] ?? prefix;
}

/**
 * Register a nVim-style `<leader>xy` action. Re-registration replaces the
 * previous entry so a `/reload` or a fork does not keep stale closures.
 */
export function registerLeader(action: LeaderAction): void {
  const keys = action.keys.replace(/\s+/g, "").toLowerCase();
  if (keys.length < 2) return;
  const index = ACTIONS.findIndex((entry) => entry.keys === keys);
  if (index >= 0) ACTIONS[index] = { ...action, keys };
  else ACTIONS.push({ ...action, keys });
}

export function leaderActions(): LeaderAction[] {
  return [...ACTIONS].sort((a, b) => a.keys.localeCompare(b.keys));
}

function matches(prefix: string): LeaderAction[] {
  return leaderActions().filter((action) => action.keys.startsWith(prefix));
}

function groupRows(actions: LeaderAction[]): string[] {
  const prefixes = [...new Set(actions.map((action) => action.keys[0]))].sort();
  return prefixes.map((prefix) => {
    const entries = actions.filter((action) => action.keys[0] === prefix);
    const keys = entries.map((entry) => entry.keys[1]).join(" ");
    return `${prefix}  ${leaderGroupLabel(prefix).padEnd(16)} ${keys}`;
  });
}

function actionRows(actions: LeaderAction[]): string[] {
  return actions.map((action) => {
    const keys = `${action.keys[0]} ${action.keys[1]}`;
    const hint = action.hint ? `  ${action.hint}` : "";
    return `${keys}   ${action.label}${hint}`;
  });
}

/**
 * nVim-style leader popup: press the trigger, then the same two-letter
 * sequence you would use after `<leader>` in `~/qf/nvim`.
 */
export async function openLeader(ctx: ExtensionContext, trigger = "space"): Promise<void> {
  const actions = leaderActions();
  if (actions.length === 0) return;
  if (!ctx.hasUI || ctx.mode !== "tui") {
    ctx.ui.notify(
      `leader ${trigger}: ${actions.map((action) => `${action.keys}=${action.label}`).join(" · ")}`,
      "info",
    );
    return;
  }

  const picked = await ctx.ui.custom<LeaderAction | undefined>(
    (tui, theme, _keybindings, done) => {
      let prefix = "";
      let cachedWidth: number | undefined;
      let cachedLines: string[] | undefined;
      const invalidate = () => {
        cachedWidth = undefined;
        cachedLines = undefined;
      };

      const render = (width: number): string[] => {
        if (cachedLines && cachedWidth === width) return cachedLines;
        const visible = prefix ? matches(prefix) : actions;
        const rowW = Math.max(28, width - 4);
        const pad = (value: string) =>
          value + " ".repeat(Math.max(0, rowW - visibleWidth(value)));
        const lines: string[] = [];
        lines.push(
          prefix
            ? `${accent(theme, tag(G.quick, "LEADER"))} ${theme.style(prefix, { fg: CRIMSON, bold: true })} ${theme.fg("dim", `· ${leaderGroupLabel(prefix[0])}`)}`
            : `${accent(theme, tag(G.quick, "LEADER"))}${theme.fg("dim", ` · ${trigger}`)}`,
        );
        lines.push(
          theme.fg(
            "dim",
            prefix
              ? "second key · backspace prefix · esc cancel"
              : "nVim <leader>xy · press the group letter, then the action",
          ),
        );
        lines.push("");
        for (const row of prefix ? actionRows(visible) : groupRows(visible)) {
          lines.push(theme.fg(prefix ? "text" : "muted", pad(row)));
        }
        cachedWidth = width;
        cachedLines = cardLines(theme, width, lines);
        return cachedLines;
      };

      return {
        render,
        handleInput(data: string) {
          if (
            matchesKey(data, Key.escape) ||
            matchesKey(data, "ctrl+c") ||
            data === "q"
          ) {
            done(undefined);
            return;
          }
          if (matchesKey(data, Key.backspace)) {
            if (prefix) {
              prefix = prefix.slice(0, -1);
              invalidate();
              tui.requestRender();
            }
            return;
          }
          const key = /^[a-z]$/.exec(data)?.[0];
          if (!key) return;
          const next = `${prefix}${key}`;
          const candidates = matches(next);
          const exact = candidates.find((action) => action.keys === next);
          if (exact) {
            done(exact);
            return;
          }
          if (candidates.length === 0) {
            done(undefined);
            return;
          }
          prefix = next;
          invalidate();
          tui.requestRender();
        },
        invalidate,
      };
    },
    { overlay: true, overlayOptions: { anchor: "top-right", width: "54%", maxHeight: "70%" } },
  );

  if (!picked) return;
  await picked.run(ctx);
}

/**
 * Bind the leader popup. `shortcut` is the always-available fallback; the
 * primary trigger is Space on an empty editor (handled by pi-board input) and
 * `trigger` is what the popup shows in its header.
 */
export function bindLeader(
  pi: ExtensionAPI,
  shortcut: KeyId = "ctrl+;",
  trigger = "space",
): void {
  pi.registerShortcut(shortcut, {
    description: "nVim-style leader popup for pi commands (space or ctrl+;)",
    handler: async (ctx) => {
      await openLeader(ctx, trigger);
    },
  });
  pi.registerCommand("keys", {
    description: "Open the nVim-style leader map for pi commands",
    handler: async (_args, ctx) => {
      await openLeader(ctx, trigger);
    },
  });
}
