import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  applyState,
  loadState,
  resolveSessionProfile,
  saveState,
  setHostProfile,
  type TrimProfile,
} from "../_shared/features.ts";
import { selectOverlay } from "../_shared/overlay.ts";
import { registerLeader } from "../_shared/leader.ts";

const PROFILES: TrimProfile[] = ["off", "strict", "read", "plan"];

const HELP: Record<TrimProfile, string> = {
  off: "all configured tools, writes anywhere",
  strict: "core tools + enabled features, writes only in /tmp/pi",
  read: "read, grep, find, ls (+ questions), writes only in /tmp/pi",
  plan: "build's tools, writes only in /tmp/pi",
};

export default function piTrim(pi: ExtensionAPI) {
  let state = loadState();
  let recorded: TrimProfile | undefined;

  /** Re-read the toggles and this session's own mode before acting. */
  function sync(ctx: ExtensionContext): void {
    state = loadState();
    state.profile = resolveSessionProfile(ctx);
    state.enabled.trim = state.profile !== "off";
    recorded = state.profile;
    if (ctx.hasUI) setHostProfile(state.profile);
  }

  function record(profile: TrimProfile): void {
    if (recorded === profile) return;
    recorded = profile;
    try {
      pi.appendEntry("pi-board:mode", { profile });
    } catch {
      // Older hosts without custom entries: the per-session file still holds it.
    }
  }

  function apply(profile: TrimProfile, ctx: ExtensionContext) {
    state.profile = profile;
    state.enabled.trim = profile !== "off";
    applyState(pi, state);
    saveState(state, ctx.sessionManager.getSessionId());
    if (ctx.hasUI) setHostProfile(profile);
    record(profile);
    pi.events.emit("pi-board:refresh", { sessionId: ctx.sessionManager.getSessionId() });
    if (ctx.hasUI) {
      ctx.ui.notify(`trim: ${profile} — ${HELP[profile]} · tools: ${pi.getActiveTools().length}`, "info");
    }
  }

  async function pickProfile(ctx: ExtensionContext): Promise<void> {
    sync(ctx);
    const picked = await selectOverlay(
      ctx,
      `Trim profile · current ${state.profile}`,
      PROFILES.map((profile) => `${profile} — ${HELP[profile]}`),
      { active: PROFILES.indexOf(state.profile), width: "62%" },
    );
    if (!picked) return;
    apply(picked.split(" ")[0] as TrimProfile, ctx);
  }

  function toggleTrim(ctx: ExtensionContext): void {
    sync(ctx);
    apply(state.profile === "off" ? "strict" : "off", ctx);
  }

  registerLeader({ keys: "m t", label: "trim profile picker", run: (ctx) => pickProfile(ctx) });
  registerLeader({ keys: "t t", label: "toggle trim allowlist", run: (ctx) => toggleTrim(ctx) });

  pi.registerCommand("trim", {
    description: "Set tool allowlist profile: off | strict | read | plan | status",
    handler: async (args, ctx) => {
      const value = args.trim().toLowerCase();
      sync(ctx);

      if (value === "status") {
        ctx.ui.notify(`trim: ${state.profile} — ${HELP[state.profile]} · tools: ${pi.getActiveTools().length}`, "info");
        return;
      }

      if (!value) {
        await pickProfile(ctx);
        return;
      }

      if (!PROFILES.includes(value as TrimProfile)) {
        ctx.ui.notify(`Unknown profile "${value}". Use: ${PROFILES.join(", ")}`, "error");
        return;
      }

      apply(value as TrimProfile, ctx);
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    sync(ctx);
    if (state.baseTools.length === 0) {
      state.baseTools = pi.getActiveTools();
    }
    saveState(state, ctx.sessionManager.getSessionId());
    recorded = state.profile;
    applyState(pi, state);
  });
}
