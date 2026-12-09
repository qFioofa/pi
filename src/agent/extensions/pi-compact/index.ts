/**
 * Model-agnostic auto-compaction.
 *
 * Pi's own threshold comes from `compaction.reserveTokens` in settings.json,
 * which is a fixed number and cannot be 300k for every context window. This
 * guard measures the real usage after every turn and compacts at
 * `compactAt(window)` — 300k, or 60% of a smaller window — so the ramp on the
 * board and the compaction point are the same number.
 *
 * Kill switch: `auto-compact 300k` in the rail `context` category (it writes
 * `compact` to `pi-board.json`), or `/trim`-style disabling of the toggle.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { compactAt } from "../_shared/ctx.ts";
import { featureEnabled, loadState } from "../_shared/features.ts";

/** After a failed compaction, wait for this much new context before retrying. */
const RETRY_TOKENS = 10_000;

function formatK(tokens: number): string {
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
}

export default function (pi: ExtensionAPI) {
  /** A compaction is running; `turn_end` keeps firing while it streams. */
  let inFlight = false;
  /** Cleared by any compaction; re-armed once usage drops back below the limit. */
  let armed = true;
  /** Token count of the last failed attempt, so we do not retry every turn. */
  let blockedAt: number | null = null;

  const check = (ctx: ExtensionContext): void => {
    if (inFlight) return;
    if (!featureEnabled(loadState(), "compact")) return;
    const usage = ctx.getContextUsage();
    const tokens = usage?.tokens ?? null;
    if (usage == null || tokens == null) return;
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
