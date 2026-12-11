/**
 * Model-agnostic auto-compaction, plus the subagent ceiling.
 *
 * Pi's own threshold comes from `compaction.reserveTokens` in settings.json,
 * which is a fixed number and cannot be 300k for every context window. This
 * guard measures the real usage after every turn and compacts at
 * `compactAt(window)` — 300k, or 60% of a smaller window — so the ramp on the
 * board and the compaction point are the same number.
 *
 * The extension also loads inside subagent sessions (pi-subagents inherits the
 * discovered extensions), so the same budget applies there. Above it a child
 * gets a hard stop: `maxTokens` in `subagents.json` (default 400k, never past
 * 90% of the model window) aborts the run instead of letting it grow without
 * bound. The main session has no such stop — it is the one with a human.
 *
 * Kill switch: `auto-compact 300k` in the rail `context` category (it writes
 * `compact` to `pi-board.json`), or `/trim`-style disabling of the toggle.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { compactAt } from "../_shared/ctx.ts";
import { featureEnabled, loadState } from "../_shared/features.ts";

/** After a failed compaction, wait for this much new context before retrying. */
const RETRY_TOKENS = 10_000;

/** Subagent ceiling when `maxTokens` is absent from `subagents.json`. */
const DEFAULT_SUBAGENT_MAX_TOKENS = 400_000;
/** Never put the ceiling past this share of the model window. */
const SUBAGENT_WINDOW_SHARE = 0.9;
/** pi-subagents names a child session `<agent type>#<first 8 hex of the id>`. */
const SUBAGENT_SESSION_NAME = /#[0-9a-f]{8}$/;

function formatK(tokens: number): string {
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
}

/**
 * `maxTokens` from `subagents.json` — the file pi-subagents reads too; unknown
 * keys survive its `/agents` settings writes because it merges into the parsed
 * document instead of rebuilding it. Missing file or bad value → the default.
 */
function subagentMaxTokens(): number {
  try {
    const raw = JSON.parse(readFileSync(join(getAgentDir(), "subagents.json"), "utf8")) as { maxTokens?: unknown };
    const value = raw?.maxTokens;
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  } catch {
    // No file, unreadable JSON or not an object: keep the default.
  }
  return DEFAULT_SUBAGENT_MAX_TOKENS;
}

/** Hard ceiling for this session, or null when it is not a subagent. */
function subagentCap(ctx: ExtensionContext, contextWindow: number): number | null {
  if (ctx.hasUI) return null;
  if (!SUBAGENT_SESSION_NAME.test(ctx.sessionManager.getSessionName() ?? "")) return null;
  const configured = subagentMaxTokens();
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return configured;
  return Math.min(configured, Math.max(1, Math.round(contextWindow * SUBAGENT_WINDOW_SHARE)));
}

export default function (pi: ExtensionAPI) {
  /** A compaction is running; `turn_end` keeps firing while it streams. */
  let inFlight = false;
  /** Cleared by any compaction; re-armed once usage drops back below the limit. */
  let armed = true;
  /** Token count of the last failed attempt, so we do not retry every turn. */
  let blockedAt: number | null = null;
  /** The subagent ceiling already fired; one abort per session is enough. */
  let capped = false;

  const check = (ctx: ExtensionContext): void => {
    if (inFlight) return;
    if (!featureEnabled(loadState(), "compact")) return;
    const usage = ctx.getContextUsage();
    const tokens = usage?.tokens ?? null;
    if (usage == null || tokens == null) return;

    // The ceiling is checked before compaction: a run this far past the budget
    // is not going to be saved by another summary, and aborting keeps the
    // cost bounded. `compactAt` sat ~100k below it, so it already had a turn.
    const cap = subagentCap(ctx, usage.contextWindow);
    if (cap != null && tokens > cap) {
      if (capped) return;
      capped = true;
      if (ctx.hasUI) ctx.ui.notify(`ctx ${formatK(tokens)} > ${formatK(cap)} — stopping agent`, "warning");
      ctx.abort();
      return;
    }

    const limit = compactAt(usage.contextWindow);
    if (tokens <= limit) {
      // Back below the budget: the next crossing may compact again.
      armed = true;
      blockedAt = null;
      return;
    }
    // A compaction (ours, Pi core's or `/compact`) just ran and the usage
    // estimate has not caught up yet — compacting again would be wasted work.
    if (!armed) return;
    if (blockedAt != null && tokens < blockedAt + RETRY_TOKENS) return;

    inFlight = true;
    armed = false;
    if (ctx.hasUI) ctx.ui.notify(`ctx ${formatK(tokens)} > ${formatK(limit)} — compacting`, "info");
    ctx.compact({
      onComplete: () => {
        inFlight = false;
      },
      onError: (error) => {
        inFlight = false;
        armed = true;
        blockedAt = tokens;
        if (ctx.hasUI) ctx.ui.notify(`compact failed: ${error.message}`, "error");
      },
    });
  };

  // Turns are where the projection grows; `session_compact` clears the guard so
  // a compaction started by Pi core (or by hand) never blocks the next check.
  pi.on("turn_end", (_event, ctx) => check(ctx));
  pi.on("session_compact", () => {
    inFlight = false;
  });
  pi.on("session_compact_failed", () => {
    inFlight = false;
  });
}
