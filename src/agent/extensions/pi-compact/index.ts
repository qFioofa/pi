/**
 * Model-agnostic auto-compaction, plus the subagent ceiling.
 *
 * Pi's own threshold comes from `compaction.reserveTokens` in settings.json,
 * which is a fixed number and cannot be 300k for every context window. This
 * guard keeps the board and the subagent ceiling on `compactAt(window)` — 300k,
 * or 60% of a smaller window.
 *
 * Compaction is *not* started from `turn_end`: `ctx.compact()` is the manual
 * entry point, it begins with `abort()` and never retries the interrupted
 * turn, so calling it inside a running agent killed the task mid-flight. Pi
 * core already compacts at threshold inside a run (before the next assistant
 * response), without aborting; this extension only covers the settled case,
 * where the run is over and a model whose `reserveTokens` sits above our budget
 * would otherwise keep a larger context than the ramp shows. The board toggle
 * `auto-compact 300k` also has to silence core's own threshold compaction,
 * which is why `session_before_compact` cancels `reason: "threshold"` when the
 * feature is off (`/compact` and overflow recovery stay available).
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
  /** Our own compaction is streaming; `agent_settled` must not stack another. */
  let inFlight = false;
  /** Token count of the last failed attempt, so we do not retry on the same size. */
  let blockedAt: number | null = null;
  /** The subagent ceiling already fired; one abort per session is enough. */
  let capped = false;

  const autoCompactEnabled = (): boolean => featureEnabled(loadState(), "compact");

  /**
   * Subagent ceiling. The child has no human to notice a runaway context, so a
   * run this far past the budget is aborted instead of compacted. Not gated by
   * the auto-compact toggle: `maxTokens` is its own limit.
   */
  const guardCeiling = (ctx: ExtensionContext): void => {
    if (capped) return;
    const usage = ctx.getContextUsage();
    const tokens = usage?.tokens ?? null;
    if (usage == null || tokens == null) return;
    const cap = subagentCap(ctx, usage.contextWindow);
    if (cap == null || tokens <= cap) return;
    capped = true;
    if (ctx.hasUI) ctx.ui.notify(`ctx ${formatK(tokens)} > ${formatK(cap)} — stopping agent`, "info");
    ctx.abort();
  };

  /**
   * Compact once the run has fully settled: nothing is streaming, so the
   * `abort()` inside `ctx.compact()` cannot cut a task short. Core's own
   * threshold compaction already ran (before the next assistant response and
   * after `agent_end`), so this only fires when our budget is tighter than the
   * model's `reserveTokens` — and after a compaction `tokens` is null, which
   * keeps it from running twice on the same context.
   */
  const compactWhenSettled = (ctx: ExtensionContext): void => {
    if (inFlight || !autoCompactEnabled()) return;
    if (!ctx.isIdle()) return;
    const usage = ctx.getContextUsage();
    const tokens = usage?.tokens ?? null;
    if (usage == null || tokens == null) return;
    const limit = compactAt(usage.contextWindow);
    if (tokens <= limit) {
      blockedAt = null;
      return;
    }
    if (blockedAt != null && tokens < blockedAt + RETRY_TOKENS) return;

    inFlight = true;
    if (ctx.hasUI) ctx.ui.notify(`ctx ${formatK(tokens)} > ${formatK(limit)} — compacting`, "info");
    ctx.compact({
      onComplete: () => {
        inFlight = false;
        blockedAt = null;
      },
      onError: (error) => {
        inFlight = false;
        blockedAt = tokens;
        if (ctx.hasUI) ctx.ui.notify(`compact failed: ${error.message}`, "error");
      },
    });
  };

  pi.on("turn_end", (_event, ctx) => guardCeiling(ctx));
  pi.on("agent_settled", (_event, ctx) => {
    // Let the settle tail run first: messages queued while settling start a new
    // run there, and compaction must never race a freshly started agent.
    setTimeout(() => compactWhenSettled(ctx), 0);
  });

  // The board toggle means "no automatic compaction", so Pi core's threshold
  // compaction stands down when it is off. Manual `/compact` and overflow
  // recovery are the user's escapes and stay untouched.
  pi.on("session_before_compact", (event) => {
    if (event.reason !== "threshold") return;
    if (autoCompactEnabled()) return;
    return { cancel: true };
  });

  // A compaction started by Pi core (or by hand) is done streaming; clearing
  // the flags here keeps our own guard from waiting on it.
  pi.on("session_compact", () => {
    inFlight = false;
  });
  pi.on("session_compact_failed", () => {
    inFlight = false;
  });
}
