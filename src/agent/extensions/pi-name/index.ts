/**
 * pi-name — a session names itself after the prompt that started it.
 *
 * Pi's session selector shows the first user message instead of a name, so a
 * list of sessions reads as a wall of prompts. This extension asks a cheap
 * model for a 2–5 word title the moment the first message is submitted and
 * hands it to `pi.setSessionName()`, which the selector and the `⌂` header
 * both use.
 *
 * Rules that keep it out of the way:
 *
 * - Only the first submitted message is used; a resumed session that already
 *   has messages is never renamed.
 * - A name the user set with `/name` (before or during our request) wins: the
 *   request is dropped and auto-naming stops for the session.
 * - Slash commands, empty prompts and machine-generated prompts are ignored.
 * - A failed, slow (>8s) or empty model answer falls back to a local heuristic
 *   over the same prompt, so a session always gets a name.
 *
 * Off switches: `PI_NAME=0` or `"name": false` in `pi-board.json` `enabled`.
 * The model is `PI_NAME_MODEL` (default `omniroute/auto/best-fast`, the `small`
 * tier of workflows/model-tiers.json), falling back to the session model.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const AGENT_DIR = process.env.PI_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const DEFAULT_MODEL = "omniroute/auto/best-fast";
const TIMEOUT_MS = 8_000;
const MAX_CHARS = 48;
/** How much of the first message the model (and the fallback) gets to see. */
const PROMPT_CHARS = 1_500;

const SYSTEM = [
  "You name chat sessions.",
  "Reply with only a title: 2 to 5 words, same language as the message,",
  "no quotes, no trailing period, no labels or prefixes.",
].join(" ");

/** `PI_NAME` / `enabled.name`, the same shape pi-chat uses. */
function enabled(): boolean {
  const env = process.env.PI_NAME;
  if (env !== undefined && env !== "") {
    return !["0", "off", "false", "no"].includes(env.toLowerCase());
  }
  try {
    const raw = readFileSync(join(AGENT_DIR, "pi-board.json"), "utf8");
    const value = (JSON.parse(raw) as { enabled?: Record<string, unknown> }).enabled?.name;
    if (typeof value === "boolean") return value;
  } catch {
    // no board config: on by default
  }
  return true;
}

/** A title must be one line, unquoted, without a trailing period. */
function clean(raw: string | undefined): string {
  if (!raw) return "";
  let text = raw.split("\n").map((line) => line.trim()).find(Boolean) ?? "";
  text = text.replace(/^(?:title|name|session)\s*[:—–-]\s*/i, "");
  text = text.replace(/^["'«»„“”`*_]+|["'«»„“”`*_]+$/g, "");
  text = text.replace(/[.!?…,;:]+$/g, "");
  text = text.replace(/\s+/g, " ").trim();
  if (text.length > MAX_CHARS) {
    text = text.slice(0, MAX_CHARS).replace(/\s+\S*$/, "");
  }
  return text.trim();
}

/**
 * Local fallback: the first meaningful line, stripped of markdown decoration
 * and cut to six words. It is what the selector shows anyway, only tidier.
 */
function heuristic(text: string): string {
  const line = text
    .split("\n")
    .map((raw) => raw.trim())
    .find((raw) => raw !== "") ?? "";
  const stripped = line
    .replace(/^[>#*\-+\d.)\s]+/, "")
    .replace(/[`*_>#|]/g, "")
    .trim();
  return stripped.split(/\s+/).filter(Boolean).slice(0, 6).join(" ");
}

function userText(ctx: ExtensionContext): string {
  try {
    const branch = (ctx.sessionManager as { getBranch?: () => unknown[] }).getBranch?.() ?? [];
    for (const raw of branch) {
      const entry = raw as { type?: string; message?: { role?: string; content?: unknown } };
      if (entry?.type !== "message" || entry.message?.role !== "user") continue;
      const content = entry.message.content;
      if (typeof content === "string") return content;
      if (Array.isArray(content)) {
        const text = content
          .filter((part) => (part as { type?: string })?.type === "text")
          .map((part) => String((part as { text?: unknown }).text ?? ""))
          .join(" ");
        if (text.trim() !== "") return text;
      }
    }
  } catch {
    // no branch to read: treat as a fresh session
  }
  return "";
}

export default function piName(pi: ExtensionAPI) {
  let armed = false;
  let naming = false;
  /** Name we wrote ourselves, so the `session_info_changed` echo is not a rename. */
  let lastSet: string | undefined;
  /** True once the user names the session by hand. */
  let manual = false;

  async function summarise(ctx: ExtensionContext, prompt: string): Promise<string> {
    const registry = ctx.modelRegistry;
    const [provider, ...rest] = (process.env.PI_NAME_MODEL ?? DEFAULT_MODEL).split("/");
    const model = (provider && rest.length > 0 ? registry.find(provider, rest.join("/")) : undefined) ?? ctx.model;
    if (!model) return "";

    const message = await registry.complete(
      model,
      {
        systemPrompt: SYSTEM,
        messages: [{ role: "user", content: prompt.slice(0, PROMPT_CHARS), timestamp: Date.now() }],
      },
      { signal: AbortSignal.timeout(TIMEOUT_MS), maxTokens: 32, temperature: 0.2 },
    );

    return message.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join(" ");
  }

  async function name(ctx: ExtensionContext, prompt: string): Promise<void> {
    naming = true;
    armed = false;
    let title = "";
    try {
      title = clean(await summarise(ctx, prompt));
    } catch {
      // provider down, timeout, or no credentials: the heuristic still works
    }
    if (!title) title = clean(heuristic(prompt));
    try {
      if (!title || manual || pi.getSessionName()) {
        naming = false;
        return;
      }
      lastSet = title;
      pi.setSessionName(title);
    } catch {
      // Session was replaced or torn down while summarise() was in flight
      // (e.g. `pi -p --no-session`): the ctx is stale, nothing to name.
    }
    naming = false;
  }

  pi.on("session_start", (_event, ctx) => {
    manual = false;
    naming = false;
    lastSet = undefined;
    const existing = pi.getSessionName();
    // A named session or one that already has a prompt is not ours to rename.
    armed = enabled() && !existing && userText(ctx).trim() === "";
  });

  pi.on("input", (event, ctx) => {
    if (!armed || naming) return;
    if (event.source !== "interactive") return;
    const text = event.text.trim();
    if (text === "" || text.startsWith("/")) return;
    void name(ctx, text);
  });

  pi.on("session_info_changed", (event) => {
    if (event.name !== undefined && event.name === lastSet) return;
    // Somebody else named it — `/name`, RPC or another extension. Hands off.
    manual = event.name !== undefined;
    armed = false;
  });
}
