/**
 * chat-preview — render the transcript Pi would draw, without a terminal.
 *
 * The chat is shaped by two things a typecheck cannot see: the Markdown
 * transformers registered by `pi-chat` (role tags, the answer card, summary and
 * custom labels) and the code-block frame patch from `_shared/markdown.ts`.
 * This script runs both against the real `Markdown` component from pi-tui and
 * the real theme, prints the result as a plain transcript, and fails loudly if
 * the fence patch stops matching — which is what happens when Pi changes how it
 * draws code blocks.
 *
 *   node scripts/chat-preview.mts           # plain text, for diffs and review
 *   node scripts/chat-preview.mts --ansi    # with the theme's colors
 *   node scripts/chat-preview.mts --width 64
 *
 * Not a test and not part of the build: Pi loads the extensions itself, and the
 * only honest check of the TUI is to run `pi`. This catches the shape.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Markdown, Text, type Component, type MarkdownTheme } from "@earendil-works/pi-tui";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { demoteHeadings, installHairlineFences } from "../src/agent/extensions/_shared/markdown.ts";
import { installInlineCopyButtons, stripCopyMarkers } from "../src/agent/extensions/_shared/copy.ts";
import piChat from "../src/agent/extensions/pi-chat/index.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ANSI = /\x1b\[[0-9;]*m/g;

const argv = process.argv.slice(2);
const keepAnsi = argv.includes("--ansi");
const widthIndex = argv.indexOf("--width");
const WIDTH = widthIndex >= 0 ? Number(argv[widthIndex + 1] ?? 88) : 88;

/* ------------------------------------------------------------------ theme */

interface ThemeFile {
  vars?: Record<string, string>;
  colors?: Record<string, string>;
}

const themeFile = JSON.parse(
  readFileSync(join(ROOT, "src/agent/themes/yugen-ash.json"), "utf8"),
) as ThemeFile;

function resolveToken(token: string | undefined, depth = 0): string | undefined {
  if (!token || depth > 8) return undefined;
  if (token.startsWith("#")) return token;
  const next = themeFile.vars?.[token] ?? themeFile.colors?.[token];
  return next ? resolveToken(next, depth + 1) : undefined;
}

function hexToAnsi(hex: string, layer: 38 | 48): string {
  const value = hex.replace("#", "");
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return `\x1b[${layer};2;${r};${g};${b}m`;
}

/** `theme.fg("mdQuote", text)` for the token names the theme actually maps. */
function fg(token: string, text: string): string {
  const hex = resolveToken(token) ?? "#A9A9A9";
  return `${hexToAnsi(hex, 38)}${text}\x1b[39m`;
}

const bold = (text: string) => `\x1b[1m${text}\x1b[22m`;
const italic = (text: string) => `\x1b[3m${text}\x1b[23m`;
const underline = (text: string) => `\x1b[4m${text}\x1b[24m`;

const markdownTheme: MarkdownTheme = {
  heading: (text) => fg("mdHeading", text),
  link: (text) => fg("mdLink", text),
  linkUrl: (text) => fg("mdLinkUrl", text),
  code: (text) => fg("mdCode", text),
  codeBlock: (text) => fg("mdCodeBlock", text),
  codeBlockBorder: (text) => fg("mdCodeBlockBorder", text),
  quote: (text) => fg("mdQuote", text),
  quoteBorder: (text) => fg("mdQuoteBorder", text),
  hr: (text) => fg("mdHr", text),
  listBullet: (text) => fg("mdListBullet", text),
  bold,
  italic,
  strikethrough: (text) => `\x1b[9m${text}\x1b[29m`,
  underline,
  codeBlockIndent: "  ",
};

/** Only what pi-chat reaches for: plain tokens, `style`, and the modifiers. */
const theme = {
  fg,
  bg: (token: string, text: string) => {
    const hex = resolveToken(token) ?? "#1E1E1E";
    return `${hexToAnsi(hex, 48)}${text}\x1b[49m`;
  },
  style: (text: string, options?: { fg?: unknown; bg?: unknown; bold?: boolean; italic?: boolean }) =>
    options?.bold ? bold(text) : text,
  bold,
  italic,
  underline,
  strikethrough: (text: string) => text,
} as unknown as Theme;

/* ------------------------------------------------------------------- pi stub */

interface TransformerContext {
  messageType: string;
  isStreaming: boolean;
  availableWidth: number;
  messageId?: string;
  timestamp?: string;
}

type Transformer = (markdown: string, context: TransformerContext) => string;
type Resolver = (toolName: string, next: () => unknown) => unknown;

const transformers: Transformer[] = [];
const resolvers: Resolver[] = [];
const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
const busHandlers = new Map<string, Array<(data: unknown) => void>>();

const stub = {
  registerMarkdownTransformer: (transformer: Transformer) => {
    transformers.push(transformer);
  },
  registerToolRenderer: (resolver: Resolver) => {
    resolvers.push(resolver);
  },
  registerCommand: () => undefined,
  registerShortcut: () => undefined,
  registerEntryRenderer: () => undefined,
  on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
    const list = handlers.get(event) ?? [];
    list.push(handler);
    handlers.set(event, list);
  },
  events: {
    on: (event: string, handler: (data: unknown) => void) => {
      const list = busHandlers.get(event) ?? [];
      list.push(handler);
      busHandlers.set(event, list);
    },
    emit: (event: string, data?: unknown) => {
      for (const handler of busHandlers.get(event) ?? []) handler(data);
    },
  },
  getSessionName: () => undefined,
  setSessionName: () => undefined,
  appendEntry: () => undefined,
  getActiveTools: () => [],
  getAllTools: () => [],
};

piChat(stub as unknown as ExtensionAPI);
installHairlineFences();
installInlineCopyButtons();

/* ------------------------------------------------------------------ checks */

// The heading rule must rewrite h3+ and leave fenced code alone. If a future Pi
// changes how headings are drawn, this is the line that says so.
const headingIn = "# A\n\n### B\n\n```\n### C\n```";
const headingOut = demoteHeadings(headingIn);
if (headingOut !== "# A\n\n## B\n\n```\n### C\n```") {
  throw new Error(`demoteHeadings changed the sample: ${JSON.stringify(headingOut)}`);
}

// The fence patch is prototype surgery: if it silently stops matching, the
// preview would show raw ``` and nothing would fail in the typecheck.
const fenceProbe = new Markdown("```ts\nx\n```\n", 0, 0, markdownTheme)
  .render(40)
  .map((line) => line.replace(ANSI, ""));
if (fenceProbe.some((line) => line.trimStart().startsWith("```"))) {
  throw new Error("hairline fences did not apply; Pi changed its code-block rendering");
}

const ctx = { hasUI: false, mode: "tui", sessionManager: { getBranch: () => [] } };

function emit(event: string, payload: unknown): void {
  for (const handler of handlers.get(event) ?? []) void handler(payload, ctx);
}

/* ------------------------------------------------------------------ samples */

const USER = [
  "**Задача** — привести вывод в порядок:",
  "",
  "- fences в коде",
  "- статус тулов",
  "- имя сессии",
].join("\n");

const WORK = [
  "Сначала посмотрю, как Pi рисует код:",
  "",
  "```ts",
  "const border = theme.codeBlockBorder('```');",
  "```",
  "",
  "Потом проверю `Markdown.prototype.render`.",
].join("\n");

const ANSWER = [
  "### Что поменялось",
  "",
  "Фенсы больше не печатаются как исходник, а заголовки не показывают решётки.",
  "",
  "| шаг | результат |",
  "|-----|-----------|",
  "| fences | hairline-рамка |",
  "| заголовки | h3 → h2 |",
  "",
  "```bash",
  "node scripts/chat-preview.mts",
  "```",
  "",
  "> Короткая цитата внутри ответа остаётся цитатой.",
].join("\n");

const SUMMARY = [
  "Компакция ветки: обсуждали рендер markdown, fences и автонейминг сессий.",
  "",
  "- fences → hairline",
  "- заголовки → h2",
].join("\n");

/* -------------------------------------------------------------------- render */

function render(markdown: string, indent = 1): string[] {
  return [...new Markdown(markdown, indent, 0, markdownTheme, undefined, { transform: (text) => text }).render(WIDTH)];
}

function transform(markdown: string, messageType: string, extra: Partial<TransformerContext> = {}): string {
  const context: TransformerContext = {
    messageType,
    isStreaming: false,
    availableWidth: WIDTH - 2,
    ...extra,
  };
  let text = markdown;
  for (const transformer of transformers) text = transformer(text, context);
  return text;
}

function section(title: string): void {
  const line = "─".repeat(Math.max(4, WIDTH - title.length - 3));
  process.stdout.write(`\n${dim(`── ${title} ${line}`)}\n`);
}

function dim(text: string): string {
  return keepAnsi ? `\x1b[2m${text}\x1b[22m` : text;
}

function print(lines: string[]): void {
  for (const line of lines) {
    process.stdout.write(`${stripCopyMarkers(keepAnsi ? line : line.replace(ANSI, ""))}\n`);
  }
}

// The classifier is fed the same way Pi feeds it: `message_update` while the
// text streams in, `message_end` for the final message.
emit("message_update", {
  message: { role: "assistant", content: [{ type: "text", text: WORK }, { type: "toolCall", name: "bash" }] },
});
emit("message_end", {
  message: { role: "assistant", content: [{ type: "text", text: WORK }, { type: "toolCall", name: "bash" }] },
});

// Deterministic turn clock: `turn_start` opens it, the offset makes the answer
// card show a plausible duration instead of 0ms.
emit("turn_start", {});
const realNow = Date.now;
Date.now = () => realNow() + 41_000;

section("prompt");
print(render(transform(USER, "user", { messageId: "u1", timestamp: "2026-12-10T11:46:00Z" })));

section("work (message with a tool call)");
print(render(transform(WORK, "assistant", { messageId: "a1" })));

section("answer card");
print(render(transform(ANSWER, "assistant", { messageId: "a2", timestamp: "2026-12-10T11:47:00Z" })));

section("compaction summary");
emit("session_compact", {});
print(render(transform(SUMMARY, "summary", { messageId: "s1" })));

section("skill block");
stub.events.emit("chat:skill", { name: "postgres-safety" });
print(render(transform("## Правила\n\n- SELECT only\n- EXPLAIN first", "custom", { messageId: "c1" })));

section("custom block");
print(render(transform("Текст кастомного сообщения пакета.", "custom", { messageId: "c2" })));

Date.now = realNow;

/* -------------------------------------------------------------- tool headers */

const fakeBase = {
  renderCall: () => new Text("native call", 0, 0),
  renderResult: () => new Text("native body", 0, 0),
};

interface FakeContext {
  durationMs?: number;
  isPartial?: boolean;
  isError?: boolean;
  executionStarted: boolean;
  state: Record<string, unknown>;
  keyHint: (key: string, description: string) => string;
  invalidate: () => void;
}

function fakeContext(overrides: Partial<FakeContext> = {}): FakeContext {
  return {
    executionStarted: true,
    state: {},
    keyHint: (key: string, description: string) => `${key} ${description}`,
    invalidate: () => undefined,
    ...overrides,
  };
}

function toolRow(toolName: string, args: unknown, context: Partial<FakeContext>): string[] {
  const resolver = resolvers[0];
  const renderers = resolver?.(toolName, () => fakeBase) as
    | {
        renderCall?: (args: unknown, theme: Theme, context: unknown) => Component;
        renderResult?: (result: unknown, options: unknown, theme: Theme, renderContext: unknown) => Component;
      }
    | undefined;
  if (!renderers?.renderCall) return [`no renderer for ${toolName}`];
  const component = renderers.renderCall(args, theme, fakeContext(context));
  return [...component.render(WIDTH)];
}

const running = toolRow("bash", { command: "bun test src/agent" }, { isPartial: true, durationMs: undefined });
const done = toolRow("read", { file_path: "src/agent/extensions/pi-chat/index.ts", offset: 540, limit: 20 }, { durationMs: 40 });
const failed = toolRow("edit", { file_path: "src/agent/extensions/nope.ts" }, { isError: true, durationMs: 12 });

section("tool headers (body stays native)");
print([...running, ...done, ...failed]);
process.stdout.write("\n");
