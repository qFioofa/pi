import type {
  ContextEditEntryDraft,
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  ProjectedSessionEntry,
  SessionProjection,
} from "@earendil-works/pi-coding-agent";
import { registerLeader } from "../_shared/leader.ts";

const PROMPT = [
  "Continue from where you left off.",
  "Do not restate the plan or the conversation context.",
  "Take the next concrete step, verify it, and stop when the task is complete or blocked.",
].join(" ");

const TRIGGER_TYPE = "pi-continue-trigger";

type MessageRecord = {
  role?: string;
  customType?: string;
  stopReason?: string;
  toolCallId?: string;
  content?: unknown;
};

type ProjectedMessage = ProjectedSessionEntry["messages"][number];

function isFailedAssistant(message: MessageRecord): boolean {
  return (
    message.role === "assistant" &&
    (message.stopReason === "error" || message.stopReason === "aborted")
  );
}

function toolCallIds(message: MessageRecord): string[] {
  if (!Array.isArray(message.content)) return [];
  return message.content.flatMap((block) => {
    if (!block || typeof block !== "object") return [];
    const entry = block as { type?: string; id?: string };
    return entry.type === "toolCall" && typeof entry.id === "string" ? [entry.id] : [];
  });
}

function isTrigger(message: MessageRecord): boolean {
  return message.role === "custom" && message.customType === TRIGGER_TYPE;
}

/** Drop failed responses (and their tool results) plus hidden continue triggers. */
function cleanMessages<T>(messages: readonly T[]): T[] {
  const droppedCalls = new Set<string>();
  const kept: T[] = [];
  for (const value of messages) {
    const message = value as MessageRecord;
    if (isFailedAssistant(message)) {
      for (const id of toolCallIds(message)) droppedCalls.add(id);
      continue;
    }
    if (
      message.role === "toolResult" &&
      typeof message.toolCallId === "string" &&
      droppedCalls.has(message.toolCallId)
    ) {
      continue;
    }
    if (isTrigger(message)) continue;
    kept.push(value);
  }
  return kept;
}

function canResume(messages: readonly ProjectedMessage[]): boolean {
  const cleaned = cleanMessages(messages);
  const last = cleaned[cleaned.length - 1] as MessageRecord | undefined;
  const hasConversation = cleaned.some((message) => (message as MessageRecord).role !== "system");
  return hasConversation && last !== undefined && last.role !== "assistant";
}

/** Entry ids that should be omitted from the model context via context_edit. */
function cleanupTargets(projection: SessionProjection): string[] {
  const failedCalls = new Set<string>();
  for (const { sourceEntry } of projection.entries) {
    if (sourceEntry.type !== "message") continue;
    const message = sourceEntry.message as unknown as MessageRecord;
    if (!isFailedAssistant(message)) continue;
    for (const id of toolCallIds(message)) failedCalls.add(id);
  }

  const targets = new Set<string>();
  for (const { sourceEntry, messages } of projection.entries) {
    if (messages.length === 0) continue;
    if (sourceEntry.type === "message") {
      const message = sourceEntry.message as unknown as MessageRecord;
      if (isFailedAssistant(message)) {
        targets.add(sourceEntry.id);
      } else if (
        message.role === "toolResult" &&
        typeof message.toolCallId === "string" &&
        failedCalls.has(message.toolCallId)
      ) {
        targets.add(sourceEntry.id);
      }
    } else if (sourceEntry.type === "custom_message" && sourceEntry.customType === TRIGGER_TYPE) {
      targets.add(sourceEntry.id);
    }
  }
  return [...targets];
}

function notify(ctx: ExtensionContext, message: string, type: "info" | "warning" | "error" = "info"): void {
  if (ctx.hasUI) ctx.ui.notify(message, type);
}

export default function piContinue(pi: ExtensionAPI) {
  let pendingInstruction = "";

  pi.on("before_agent_start", (event) => {
    const instruction = pendingInstruction;
    if (!instruction) return;
    pendingInstruction = "";
    return { systemPrompt: `${event.systemPrompt}\n\n${instruction}` };
  });

  pi.on("session_start", () => {
    pendingInstruction = "";
  });

  function continueTurn(ctx: ExtensionContext, hint: string): void {
    if (!ctx.isIdle()) {
      notify(ctx, "continue: wait for the current turn to finish");
      return;
    }
    const projection = ctx.sessionManager.buildSessionProjection();
    if (!canResume(projection.messages)) {
      notify(ctx, "continue: last response is complete; nothing to resume");
      return;
    }
    const focus = hint.trim();
    pendingInstruction = focus ? `${PROMPT} Focus: ${focus}` : PROMPT;
    try {
      pi.sendMessage(
        { customType: TRIGGER_TYPE, content: [], display: false },
        { triggerTurn: true },
      );
    } catch (error) {
      pendingInstruction = "";
      throw error;
    }
    notify(ctx, "continue: resuming the interrupted request");
  }

  async function cleanContext(ctx: ExtensionCommandContext): Promise<void> {
    if (!ctx.isIdle()) {
      notify(ctx, "clean: wait for the current turn to finish");
      return;
    }
    const projection = ctx.sessionManager.buildSessionProjection();
    const targets = cleanupTargets(projection);
    if (targets.length === 0) {
      notify(ctx, "clean: no failed responses in context");
      return;
    }
    const manager = ctx.sessionManager as unknown as {
      appendContextEdit?: (targetId: string, replacement: null) => string;
    };
    if (typeof manager.appendContextEdit !== "function") {
      notify(ctx, "clean: this Pi version does not support context edits", "error");
      return;
    }
    for (const targetId of targets) manager.appendContextEdit(targetId, null);
    notify(
      ctx,
      `clean: removed ${targets.length} failed ${targets.length === 1 ? "message" : "messages"} from context`,
    );
    const reload = (ctx as Partial<ExtensionCommandContext>).reload;
    if (typeof reload === "function") await reload.call(ctx);
  }

  pi.on("context", (event) => {
    const messages = event.messages;
    const cleaned = cleanMessages(messages);
    if (cleaned.length === messages.length) return;
    return { messages: cleaned };
  });

  pi.on("agent_before_settle", (event, ctx) => {
    const targets = cleanupTargets(ctx.sessionManager.buildSessionProjection());
    if (targets.length === 0) return;
    const existing = new Set(
      event.entries.flatMap((entry) =>
        entry.type === "context_edit" && entry.replacement === null ? [entry.targetId] : [],
      ),
    );
    const additions: ContextEditEntryDraft[] = targets
      .filter((targetId) => !existing.has(targetId))
      .map((targetId) => ({ type: "context_edit", targetId, replacement: null }));
    if (additions.length === 0) return;
    return { entries: [...event.entries, ...additions] };
  });

  pi.registerCommand("continue", {
    description: "Resume an interrupted request without sending a new message",
    handler: async (args, ctx) => {
      continueTurn(ctx, args);
    },
  });

  pi.registerCommand("cont", {
    description: "Alias for /continue",
    handler: async (args, ctx) => {
      continueTurn(ctx, args);
    },
  });

  pi.registerCommand("clean", {
    description: "Remove failed or aborted responses from the model context",
    handler: async (_args, ctx) => {
      await cleanContext(ctx);
    },
  });

  registerLeader({
    keys: "i c",
    label: "resume interrupted request without a new message",
    run: (ctx) => continueTurn(ctx, ""),
  });
}
