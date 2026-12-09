import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { registerLeader } from "../_shared/leader.ts";

const PROMPT = [
  "Continue from where you left off.",
  "Do not restate the plan or the conversation context.",
  "Take the next concrete step, verify it, and stop when the task is complete or blocked.",
].join(" ");

export default function piContinue(pi: ExtensionAPI) {
  const send = pi.sendUserMessage.bind(pi) as (
    content: string,
    options?: { deliverAs?: "steer" | "followUp" },
  ) => Promise<void>;

  async function continueTurn(ctx: ExtensionContext, hint: string): Promise<void> {
    const focus = hint.trim();
    const text = focus ? `${PROMPT} Focus: ${focus}` : PROMPT;
    const streaming = !ctx.isIdle();
    try {
      await send(text, streaming ? { deliverAs: "followUp" } : undefined);
      if (ctx.hasUI) {
        ctx.ui.notify(
          streaming
            ? "continue: queued after the current turn"
            : "continue: next turn started",
          "info",
        );
      }
    } catch (error) {
      if (ctx.hasUI) {
        ctx.ui.notify(
          `continue: ${error instanceof Error ? error.message : String(error)}`,
          "error",
        );
      }
    }
  }

  pi.registerCommand("continue", {
    description: "Continue the current task without restating context",
    handler: async (args, ctx) => {
      await continueTurn(ctx, args);
    },
  });

  pi.registerCommand("cont", {
    description: "Alias for /continue",
    handler: async (args, ctx) => {
      await continueTurn(ctx, args);
    },
  });

  registerLeader({
    keys: "i c",
    label: "continue without restating context",
    run: (ctx) => continueTurn(ctx, ""),
  });
}
