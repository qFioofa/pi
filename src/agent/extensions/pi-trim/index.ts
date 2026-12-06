import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  applyState,
  loadState,
  saveState,
  type TrimProfile,
} from "../_shared/features.ts";

const PROFILES: TrimProfile[] = ["off", "strict", "read", "plan"];

const HELP: Record<TrimProfile, string> = {
  off: "all configured tools",
  strict: "core tools + enabled features",
  read: "read, grep, find, ls (+ questions)",
  plan: "read, grep, find, ls, ask_user_question",
};

export default function piTrim(pi: ExtensionAPI) {
  let state = loadState();

  function apply(profile: TrimProfile, ctx: ExtensionContext) {
    state.profile = profile;
    state.enabled.trim = profile !== "off";
    applyState(pi, state);
    saveState(state);
    pi.events.emit("pi-board:refresh", {});
    if (ctx.hasUI) {
      ctx.ui.notify(`trim: ${profile} — ${HELP[profile]} · tools: ${pi.getActiveTools().length}`, "info");
    }
  }

  pi.registerCommand("trim", {
    description: "Set tool allowlist profile: off | strict | read | plan | status",
    handler: async (args, ctx) => {
      const value = args.trim().toLowerCase();

      if (value === "status") {
        ctx.ui.notify(`trim: ${state.profile} — ${HELP[state.profile]} · tools: ${pi.getActiveTools().length}`, "info");
        return;
      }

      if (!value) {
        if (ctx.mode !== "tui") {
          ctx.ui.notify(`trim profiles: ${PROFILES.join(", ")}`, "info");
          return;
        }
        const picked = await ctx.ui.select(
          `Trim profile (current: ${state.profile})`,
          PROFILES.map((profile) => `${profile} — ${HELP[profile]}`),
        );
        if (!picked) return;
        apply(picked.split(" ")[0] as TrimProfile, ctx);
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
    state = loadState();
    if (state.baseTools.length === 0) {
      state.baseTools = pi.getActiveTools();
      saveState(state);
    }
    applyState(pi, state);
  });
}
