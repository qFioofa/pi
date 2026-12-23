/**
 * pi-chat — every transcript block says what it is, where it came from and
 * whether it is worth reading.
 *
 * Pi draws a prompt as a filled panel, an answer as bare markdown and a tool
 * call as a state-tinted box, so a turn reads as one stream: the prompt, three
 * "let me look at that file" notes, six tool rows and the real answer all
 * arrive with the same weight. This extension gives each block a one-line tag
 * and pushes everything that is not the answer into a dimmed lane:
 *
 *   ▌ you · 03 · 14:22                     prompt panel (inline code, mdCode)
 *   ⋮ work · 12 lines · 3 tools · read     progress note, body quoted (mdQuote)
 *   ✦ answer · done · 12 lines · ≈40s      the answer, full contrast + rule
 *   ◌ thinking · 24 lines                  reasoning, body quoted
 *   ⇄ mcp · jira/search ✓ 320ms · 3 lines  tool row with a status footer
 *
 * Work or answer: an assistant message that carried tool calls is work, one
 * that did not is the answer. A markdown transformer only receives text, never
 * the message, so the classifier learns from `message_update` (tool-call parts
 * stream in), `message_end`, and the session branch on resume — keyed by the
 * first 64 characters of the message text. Unknown blocks fall back to
 * `✦ answer`, the safe default.
 *
 * Markdown is the only lever for message text: no colors, no boxes. The tag
 * therefore uses bold, inline code (`mdCode`) and blockquote (`mdQuote`), which
 * is also where the dimming comes from.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  Container,
  Text,
  parseColor,
  visibleWidth,
  type Component,
} from "@earendil-works/pi-tui";
import type {
  ExtensionAPI,
  ExtensionContext,
  Theme,
  ToolRendererResolver,
} from "@earendil-works/pi-coding-agent";
import { glyph } from "../_shared/glyphs.ts";
import { demoteHeadings, installHairlineFences } from "../_shared/markdown.ts";
import { copyToken, skipInlineCopy } from "../_shared/copy.ts";
import { installSelectionIsolation } from "../_shared/selection.ts";

/** Mirrors themes/yugen-ash.json vars, so chat glyphs and the panels agree. */
const HUE = {
  accent: "#FFBE89",
  blue: "#79A0AA",
  green: "#7EAB8E",
  red: "#F57A7A",
  yellow: "#FFF2AF",
  violet: "#C678DD",
  seafoam: "#8DD3C3",
  gold: "#D4A017",
  coral: "#FF9E8B",
  muted: "#A9A9A9",
  dim: "#696969",
} as const;

type Hue = keyof typeof HUE;

const MARK = {
  you: glyph("▌") || "|",
  agent: glyph("✦") || "*",
  work: glyph("⋮") || ":",
  thinking: glyph("◌") || "o",
  inspect: glyph("◈") || "o",
  edit: glyph("✎") || "w",
  shell: glyph("❯") || "$",
  web: glyph("↪") || "^",
  mcp: glyph("⇄") || "m",
  agents: glyph("☰") || "a",
  diagram: glyph("✦") || "*",
  ask: glyph("?") || "?",
  tool: glyph("◆") || "*",
  summary: glyph("▣") || "=",
  skill: glyph("⌁") || "@",
  ok: glyph("✓") || "v",
  fail: glyph("✕") || "x",
} as const;

const FRAMES = [
  glyph("⠋") || "|",
  glyph("⠙") || "/",
  glyph("⠹") || "-",
  glyph("⠸") || "\\",
  glyph("⠼") || "|",
  glyph("⠴") || "/",
  glyph("⠦") || "-",
  glyph("⠧") || "\\",
];
const FRAME_MS = 160;
/** How long a summary/skill marker may wait for the block it describes. */
const SUMMARY_TTL_MS = 60_000;
/** Same preview budget the host fallback uses. */
const PREVIEW_LINES = 10;
/** Silent-reading speed used for the "should I read this" hint. */
const WORDS_PER_SECOND = 3.3;

/* ------------------------------------------------------------------ config */

const AGENT_DIR = process.env.PI_AGENT_DIR ?? join(homedir(), ".pi", "agent");

/**
 * One flag per behaviour, read from `pi-board.json` `enabled` and overridable
 * per process, so the chat can be muted without editing the extension.
 */
function flag(key: string, fallback: boolean): boolean {
  const env = process.env[`PI_CHAT_${key.replace(/-/g, "_").toUpperCase()}`];
  if (env !== undefined && env !== "") {
    return !["0", "off", "false", "no"].includes(env.toLowerCase());
  }
  try {
    const raw = readFileSync(join(AGENT_DIR, "pi-board.json"), "utf8");
    const value = (JSON.parse(raw) as { enabled?: Record<string, unknown> }).enabled?.[key];
    if (typeof value === "boolean") return value;
  } catch {
    // no board config: the default stands
  }
  return fallback;
}

/* -------------------------------------------------------------- formatting */

/** `12 lines`, `1 line` — plural without a dependency. */
function count(value: number, word: string): string {
  return `${value} ${word}${value === 1 ? "" : "s"}`;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function clock(timestamp: string | undefined): string | undefined {
  if (!timestamp) return undefined;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return undefined;
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function lineCount(markdown: string): number {
  return markdown.split("\n").filter((line) => line.trim() !== "").length;
}

/** `12 lines`, or nothing for a one-liner — the hint must never be noise. */
function volume(markdown: string): string | undefined {
  const lines = lineCount(markdown);
  return lines > 1 ? count(lines, "line") : undefined;
}

/** Reading time, only when a block is long enough for the hint to matter. */
function readingTime(markdown: string): string | undefined {
  const words = markdown.trim().split(/\s+/).filter(Boolean).length;
  if (words < 40) return undefined;
  const seconds = words / WORDS_PER_SECOND;
  if (seconds < 10) return `≈${Math.round(seconds)}s`;
  if (seconds < 60) return `≈${Math.round(seconds / 5) * 5}s`;
  return `≈${Math.round(seconds / 60)}m`;
}

/**
 * A tag is one logical line. On a narrow terminal drop trailing facts instead
 * of letting markdown wrap the header into the body; the role always survives.
 */
function fit(parts: Array<string | undefined>, width: number | undefined): string {
  const kept: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    const candidate = [...kept, part].join(" · ");
    if (kept.length > 0 && width !== undefined && width > 0 && visibleWidth(candidate) > width) {
      break;
    }
    kept.push(part);
  }
  return kept.join(" · ");
}

/**
 * Body of a non-answer block. A blockquote is the only markdown shape that
 * reaches `mdQuote` (muted) with the `mdQuoteBorder` spine, so it is what makes
 * a progress note stop competing with the answer.
 *
 * Prose is quoted in segments around fenced code: the renderer applies the
 * quote style to every line of its children, so a quoted fence would italicise
 * the code and re-wrap it at the narrower width. A fence stays outside the
 * quote and keeps its own colors — the part of a work note worth looking at.
 */
function dimBody(markdown: string): string {
  const out: string[] = [];
  let prose: string[] = [];
  let fence: string | null = null;

  const flush = () => {
    let from = 0;
    let to = prose.length;
    while (from < to && prose[from]?.trim() === "") from += 1;
    while (to > from && prose[to - 1]?.trim() === "") to -= 1;
    if (from < to) {
      // `> > text` would turn a quoted line into a nested quote; escape it.
      out.push(
        prose
          .slice(from, to)
          .map((line) => {
            if (line.trim() === "") return ">";
            return `> ${line.startsWith(">") ? `\\${line}` : line}`;
          })
          .join("\n"),
      );
    }
    prose = [];
  };

  for (const line of markdown.split("\n")) {
    if (fence === null) {
      const open = /^\s*(```|~~~)/.exec(line);
      if (!open) {
        prose.push(line);
        continue;
      }
      flush();
      fence = open[1] ?? "```";
      out.push(line);
      continue;
    }
    out.push(line);
    if (new RegExp(`^\\s*${fence}`).test(line)) fence = null;
  }
  flush();
  return out.join("\n");
}

/* -------------------------------------------------------------- classifier */

interface WorkInfo {
  tools: number;
  names: string[];
}

interface TransformerContext {
  messageType: "user" | "assistant" | "assistant-thinking" | "custom" | "summary" | "changelog";
  isStreaming: boolean;
  availableWidth?: number;
  messageId?: string;
  timestamp?: string;
}

/**
 * First 64 characters of the message, whitespace-normalised. The text keeps
 * growing while streaming and the map has to keep matching, so the key may not
 * depend on length or on the tail.
 */
function fingerprint(markdown: string): string {
  return markdown.trim().replace(/\s+/g, " ").slice(0, 64);
}

/** Every non-empty text block, in order. One message can carry several. */
function textParts(content: unknown): string[] {
  if (typeof content === "string") return [content.trim()].filter(Boolean);
  if (!Array.isArray(content)) return [];
  return content
    .filter((part) => (part as { type?: string })?.type === "text")
    .map((part) => String((part as { text?: unknown }).text ?? "").trim())
    .filter(Boolean);
}

/**
 * Fingerprint of the first text block without materialising the message. A
 * streaming update arrives per token, and a note can be tens of kilobytes, so
 * the hot path may only ever read 64 characters.
 */
function firstTextPrefix(content: unknown): string | undefined {
  if (typeof content === "string") return fingerprint(content);
  if (!Array.isArray(content)) return undefined;
  for (const raw of content) {
    const part = raw as { type?: string; text?: unknown };
    if (part?.type !== "text") continue;
    const text = String(part.text ?? "").trim();
    if (text === "") continue;
    return text.replace(/\s+/g, " ").slice(0, 64);
  }
  return undefined;
}

function toolCallsOf(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const names: string[] = [];
  for (const raw of content) {
    if (!raw || typeof raw !== "object") continue;
    const part = raw as { type?: string; name?: unknown; function?: { name?: unknown } };
    const type = String(part.type ?? "");
    if (type !== "toolCall" && type !== "tool_call" && type !== "tool_use") continue;
    names.push(String(part.name ?? part.function?.name ?? "tool"));
  }
  return names;
}

/* ------------------------------------------------------------------- tools */

interface Family {
  glyph: string;
  hue: Hue;
  label: string;
}

const FAMILIES: Array<{ test: RegExp; family: Family }> = [
  { test: /^mcp__/, family: { glyph: MARK.mcp, hue: "violet", label: "mcp" } },
  {
    test: /^(read|grep|find|ls|glob)$/,
    family: { glyph: MARK.inspect, hue: "blue", label: "read" },
  },
  {
    test: /^(edit|write|multiedit|apply_patch)$/,
    family: { glyph: MARK.edit, hue: "yellow", label: "edit" },
  },
  {
    test: /^(bash|powershell|shell)$/,
    family: { glyph: MARK.shell, hue: "seafoam", label: "shell" },
  },
  {
    test: /^(web_|fetch|browse|source_check|get_search_content)/,
    family: { glyph: MARK.web, hue: "blue", label: "web" },
  },
  {
    test: /^(workflow|workflow_control|agent|subagent|spawn_agent|steer_subagent|contact_supervisor)$/,
    family: { glyph: MARK.agents, hue: "accent", label: "agents" },
  },
  {
    test: /^(plantuml|diagram)$/,
    family: { glyph: MARK.diagram, hue: "gold", label: "diagram" },
  },
  {
    test: /^(ask_user_question|board_ask|question)$/,
    family: { glyph: MARK.ask, hue: "coral", label: "ask" },
  },
  {
    test: /^(lens_|lsp_|diagnostics)/,
    family: { glyph: MARK.inspect, hue: "green", label: "lens" },
  },
];

const GENERIC: Family = { glyph: MARK.tool, hue: "muted", label: "tool" };

function familyOf(toolName: string): Family {
  const name = toolName.toLowerCase();
  for (const entry of FAMILIES) if (entry.test.test(name)) return entry.family;
  return GENERIC;
}

/** `mcp__jira__search` → `jira/search`: the server is the useful half. */
function shortToolName(toolName: string, family: Family): string {
  if (family.label !== "mcp") return toolName;
  const [, server, ...rest] = toolName.split("__");
  if (!server) return toolName;
  return rest.length > 0 ? `${server}/${rest.join("__")}` : server;
}

function paint(theme: Theme, hue: Hue, text: string, bold = false): string {
  return theme.style(text, { fg: parseColor(HUE[hue]), bold });
}

function frame(): string {
  return FRAMES[Math.floor(Date.now() / FRAME_MS) % FRAMES.length] ?? "*";
}

function duration(ms: number): string {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 1) return `${Math.round(ms)}ms`;
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m${String(Math.round(seconds % 60)).padStart(2, "0")}s`;
}

/** First two meaningful arguments: a path, a command, or `key=value`. */
function summariseArgs(args: unknown): string {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "";
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    if (value == null || value === "") continue;
    if (typeof value === "string") {
      parts.push(value.length > 72 ? `${value.slice(0, 71)}…` : value);
    } else if (typeof value === "number" || typeof value === "boolean") {
      parts.push(`${key}=${value}`);
    } else {
      const text = JSON.stringify(value) ?? "";
      parts.push(`${key}=${text.length > 48 ? `${text.slice(0, 47)}…` : text}`);
    }
    if (parts.length >= 2) break;
  }
  return parts.join(" · ");
}

/**
 * The subject a built-in row should show. Built-ins carry real paths, commands
 * and patterns, so their own argument wins over the generic `key=value` pairs;
 * a truncated `old_string` from an edit would say nothing.
 */
function builtinSubject(toolName: string, args: unknown): string {
  if (!args || typeof args !== "object" || Array.isArray(args)) return summariseArgs(args);
  const a = args as Record<string, unknown>;
  const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
  const path = text(a.file_path) || text(a.path);
  const range = (): string => {
    const offset = typeof a.offset === "number" ? a.offset : undefined;
    const limit = typeof a.limit === "number" ? a.limit : undefined;
    if (offset === undefined && limit === undefined) return "";
    const start = offset ?? 1;
    return `:${start}${limit ? `-${start + limit - 1}` : ""}`;
  };

  switch (toolName) {
    case "read":
      return `${path}${range()}`;
    case "edit":
    case "write":
      return path;
    case "bash":
    case "powershell":
    case "shell":
      return text(a.command);
    case "grep":
    case "find":
      return [text(a.pattern), path].filter(Boolean).join(" · ");
    case "ls":
      return path || ".";
    default:
      return summariseArgs(args);
  }
}

/** `⠋ running`, `✓ 320ms`, `✕ failed` — the state of a row that keeps its body. */
function stateTag(theme: Theme, family: Family, context: ContextLike): string | undefined {
  if (context.isPartial) return paint(theme, family.hue, `${frame()} running`);
  if (context.isError) return paint(theme, "red", `${MARK.fail} failed`);
  if (typeof context.durationMs === "number") {
    return paint(theme, "green", `${MARK.ok} ${duration(context.durationMs)}`);
  }
  return undefined;
}

/**
 * Header for a tool that keeps its own renderers. The glyph and the family say
 * which agent acted, the tag says whether it is still running, and the subject
 * repeats the path or command the native header showed — the body below stays
 * native, so diffs, output previews and syntax highlighting are untouched.
 */
function callHeader(
  theme: Theme,
  family: Family,
  toolName: string,
  args: unknown,
  context: ContextLike,
): string {
  const head = paint(theme, family.hue, `${family.glyph} ${toolName}`, true);
  const subject = builtinSubject(toolName, args);
  return [head, stateTag(theme, family, context), subject ? theme.fg("dim", subject) : undefined]
    .filter((part): part is string => Boolean(part))
    .join(theme.fg("dim", " · "));
}

interface ResultLike {
  content?: Array<{ type?: string; text?: unknown }>;
  isError?: boolean;
}
interface OptionsLike {
  expanded: boolean;
  isPartial: boolean;
}
interface ContextLike {
  durationMs?: number;
  isPartial?: boolean;
  isError?: boolean;
  keyHint?: (keybinding: string, description: string) => string;
}

function textOutput(result: unknown): string {
  return ((result as ResultLike | undefined)?.content ?? [])
    .filter((part) => part?.type === "text")
    .map((part) => String(part.text ?? ""))
    .join("\n")
    .trim();
}

/**
 * Generic tool row for tools without their own renderers: a status footer and a
 * capped preview at the dim end of the ramp, drawn inside the host's tinted box.
 */
function resultComponent(
  theme: Theme,
  family: Family,
  result: ResultLike | undefined,
  options: OptionsLike,
  context: ContextLike,
): Component {
  const container = new Container();
  const output = textOutput(result);
  const lines = output ? output.split("\n") : [];
  const shown = options.expanded ? lines : lines.slice(0, PREVIEW_LINES);
  const hidden = lines.length - shown.length;

  const state = options.isPartial
    ? paint(theme, family.hue, `${frame()} running`)
    : `${result?.isError ? paint(theme, "red", `${MARK.fail} failed`) : paint(theme, "green", MARK.ok)}${
        typeof context.durationMs === "number"
          ? ` ${theme.fg("muted", duration(context.durationMs))}`
          : ""
      }`;

  const facts = [state];
  if (lines.length > 0) facts.push(theme.fg("muted", count(lines.length, "line")));
  if (hidden > 0) {
    const hint = context.keyHint?.("app.tools.expand", "to expand") ?? "ctrl+o";
    facts.push(theme.fg("dim", `${hidden} hidden · ${hint}`));
  }
  container.addChild(new Text(facts.join(theme.fg("dim", " · ")), 0, 0));

  // A failure has to say why without the user expanding the row; the preview
  // would only repeat that line, so one of the two is shown, never both.
  const reason = result?.isError && !options.expanded
    ? (lines.find((line) => line.trim() !== "") ?? "").trim()
    : "";
  if (reason) {
    container.addChild(new Text(theme.fg("error", reason.slice(0, 140)), 0, 0));
  }

  if (shown.length > 0 && !reason) {
    const body = shown.map((line) => theme.fg("dim", line)).join("\n");
    container.addChild(new Text(`\n${body}`, 0, 0));
  }
  return container;
}

/* --------------------------------------------------------------- extension */

export default function piChat(pi: ExtensionAPI) {
  installSelectionIsolation();
  let tagsOn = flag("chat", true);
  let dimOn = flag("chat-dim", true);
  let toolsOn = flag("chat-tools", true);
  // The fence patch rewrites every rendered code block, so it has its own switch.
  if (flag("chat-fences", true)) installHairlineFences();

  // Turn clock for the answer card. `turn_start` opens it, `turn_end` freezes
  // it; a resumed session has neither, so the card shows no duration.
  let turnStartedAt: number | undefined;
  let turnEndedMs: number | undefined;
  // Which kind the next summary is, and the skill a `custom` block came from.
  let summaryNote: { kind: "compaction" | "branch"; at: number } | undefined;
  let skillNote: { name: string; at: number } | undefined;
  // Wall clock of a finished answer, keyed by its text prefix.
  const answerMs = new Map<string, number>();

  // Classifier state: which assistant messages were work, and the turn number
  // of every prompt. Keyed by entry id (persisted) and by text prefix (live).
  const workByFp = new Map<string, WorkInfo>();
  const workById = new Map<string, WorkInfo>();
  const turnByFp = new Map<string, number>();
  const turnById = new Map<string, number>();
  let turns = 0;

  function store(fp: string, info: WorkInfo): void {
    const known = workByFp.get(fp);
    if (!known || info.tools >= known.tools) workByFp.set(fp, info);
  }

  function infoOf(content: unknown): WorkInfo | undefined {
    const names = toolCallsOf(content);
    return names.length > 0 ? { tools: names.length, names } : undefined;
  }

  /** Streaming feed: the cheap prefix of the first text block only. */
  function rememberLive(content: unknown): void {
    const info = infoOf(content);
    if (!info) return;
    const prefix = firstTextPrefix(content);
    if (prefix) store(prefix, info);
  }

  /**
   * Final feed and resume: every text block, plus the entry id. The transformer
   * gets one block at a time, so each block needs its own key.
   */
  function rememberAll(content: unknown, id?: string): void {
    const info = infoOf(content);
    if (!info) return;
    const parts = textParts(content);
    if (parts.length > 0) {
      store(fingerprint(parts.join("\n")), info);
      for (const part of parts) store(fingerprint(part), info);
    }
    if (id) workById.set(id, info);
  }

  /** Turn of a prompt: the one it was already assigned, or the next one. */
  function turnFor(messageId: string | undefined, markdown: string): number {
    if (messageId) {
      const known = turnById.get(messageId);
      if (known !== undefined) return known;
    }
    const fp = fingerprint(markdown);
    const known = turnByFp.get(fp);
    if (known !== undefined) return known;
    turns += 1;
    turnByFp.set(fp, turns);
    if (messageId) turnById.set(messageId, turns);
    return turns;
  }

  /**
   * Turn an answer belongs to. An answer is not a prompt, so it inherits the
   * turn that is open rather than opening the next one; the first sighting is
   * memoised, so a later re-render does not borrow a newer turn.
   */
  function answerTurn(markdown: string): number {
    const fp = fingerprint(markdown);
    const known = turnByFp.get(fp);
    if (known !== undefined) return known;
    const current = Math.max(turns, 1);
    turnByFp.set(fp, current);
    return current;
  }

  function workFor(messageId: string | undefined, markdown: string): WorkInfo | undefined {
    if (messageId) {
      const known = workById.get(messageId);
      if (known) return known;
    }
    return workByFp.get(fingerprint(markdown));
  }

  /**
   * Rebuild the classifier from the active branch — `getBranch()`, not every
   * entry, because abandoned branches are alternative histories.
   */
  function rebuild(ctx: ExtensionContext): void {
    workByFp.clear();
    workById.clear();
    turnByFp.clear();
    turnById.clear();
    answerMs.clear();
    turns = 0;

    let branch: unknown[] = [];
    try {
      branch = (ctx.sessionManager as { getBranch?: () => unknown[] }).getBranch?.() ?? [];
    } catch {
      branch = [];
    }

    for (const raw of branch) {
      const entry = raw as {
        id?: string;
        type?: string;
        message?: { role?: string; content?: unknown };
      };
      if (entry?.type !== "message" || !entry.message) continue;
      if (entry.message.role === "user") {
        turns += 1;
        if (entry.id) turnById.set(entry.id, turns);
        for (const part of textParts(entry.message.content)) {
          turnByFp.set(fingerprint(part), turns);
        }
      } else if (entry.message.role === "assistant") {
        rememberAll(entry.message.content, entry.id);
        // An answer belongs to the prompt before it, so its text keeps that
        // turn across a resume instead of falling back to the last one.
        if (turns > 0) {
          for (const part of textParts(entry.message.content)) {
            turnByFp.set(fingerprint(part), turns);
          }
        }
      }
    }
  }

  /** Short, de-duplicated tool list for a work tag: `read, bash +2`. */
  function toolNames(info: WorkInfo): string | undefined {
    const unique = [...new Set(info.names.map((name) => shortToolName(name, familyOf(name))))];
    if (unique.length === 0) return undefined;
    const shown = unique.slice(0, 3).join(", ");
    return unique.length > 3 ? `${shown} +${unique.length - 3}` : shown;
  }

  // Transformers reshape markdown only — no ANSI, no borders. The one color they
  // can reach is `mdCode`, so the prompt header wears inline code while the
  // agent header stays bold: shape, weight and hue all differ.
  const label = (text: string) => `**${text}**`;
  const codeLabel = (text: string) => `\`${text}\``;

  /**
   * Time the current turn has been running. The transformer runs on the final
   * render of the answer, before `turn_end`, so this is the turn's real cost in
   * wall clock; the value is memoised per answer so a later resize does not
   * borrow the clock of a newer turn. On a resumed session there is no start
   * time and the stamp is omitted rather than invented.
   */
  function turnClock(markdown: string): string | undefined {
    const fp = fingerprint(markdown);
    const live =
      turnEndedMs ?? (turnStartedAt === undefined ? undefined : Date.now() - turnStartedAt);
    if (live === undefined) return answerMs.get(fp) ? duration(answerMs.get(fp) ?? 0) : undefined;
    if (answerMs.size > 500) answerMs.clear();
    answerMs.set(fp, live);
    return duration(live);
  }

  /** `▣ summary · compaction · 12 lines` — compaction and branch summaries differ. */
  function summaryKind(): string {
    if (summaryNote === undefined) return "summary";
    if (Date.now() - summaryNote.at > SUMMARY_TTL_MS) return "summary";
    const kind = summaryNote.kind;
    summaryNote = undefined;
    return kind;
  }

  /** `⌁ skill · name` while a freshly expanded skill block is on screen. */
  function customKind(): string {
    if (skillNote !== undefined && Date.now() - skillNote.at < SUMMARY_TTL_MS) {
      const name = skillNote.name;
      skillNote = undefined;
      return `${MARK.skill} skill${name ? ` · ${name}` : ""}`;
    }
    return `${MARK.tool} custom`;
  }

  // 1. Role and status tags ----------------------------------------------
  pi.registerMarkdownTransformer(
    (markdown, context) => {
      if (!tagsOn || !markdown.trim()) return markdown;
      const meta = context as unknown as TransformerContext;
      // Pi prints `### ` for h3+ and this is the only pass that sees the source.
      const source = markdown;
      const copy = () => copyToken(source, "message");
      const copySuffix = () => (meta.isStreaming ? "" : ` ${copy()}`);
      // Reserve room for the copy button so a full-width tag never wraps it
      // onto an orphan line.
      const tagWidth =
        meta.availableWidth === undefined ? undefined : Math.max(1, meta.availableWidth - 2);
      const body = demoteHeadings(markdown);

      if (meta.messageType === "user") {
        const tag = fit(
          [`${MARK.you} you`, pad(turnFor(meta.messageId, markdown)), clock(meta.timestamp)],
          tagWidth,
        );
        // The whole tag is inline code; skip the generic inline-code button so
        // the tag owns a single copy control for the message.
        skipInlineCopy(tag);
        return `${codeLabel(tag)} ${copy()}\n\n${body}`;
      }

      if (meta.messageType === "assistant-thinking") {
        const tag = fit(
          [`${MARK.thinking} thinking`, volume(markdown), readingTime(markdown)],
          tagWidth,
        );
        return `${label(tag)}${copySuffix()}\n\n${dimOn ? dimBody(body) : body}`;
      }

      if (meta.messageType === "assistant") {
        const work = workFor(meta.messageId, markdown);

        if (work) {
          const tag = fit(
            [
              `${MARK.work} work`,
              meta.isStreaming ? "working" : undefined,
              volume(markdown),
              count(work.tools, "tool"),
              toolNames(work),
            ],
            tagWidth,
          );
          // Dim only once the note is finished: re-indenting a streaming block
          // on every token would make the transcript jump.
          const quote = dimOn && !meta.isStreaming ? dimBody(body) : body;
          return `${label(tag)}${copySuffix()}\n\n${quote}`;
        }

        if (meta.isStreaming) {
          const tag = fit(
            [`${MARK.agent} answer`, "working", readingTime(markdown)],
            tagWidth,
          );
          return `${label(tag)}\n\n${body}`;
        }

        // The answer is the one block worth reading, so it gets a card: a rule,
        // the tag, a rule, the text, and a closing line that says the turn is
        // over. Two rules and a stamp are the only marks a transformer can make.
        const tag = fit(
          [`${MARK.agent} answer`, "done", volume(markdown), readingTime(markdown)],
          tagWidth,
        );
        const closer = fit(
          [`${MARK.ok} turn ${pad(answerTurn(markdown))}`, turnClock(markdown)],
          tagWidth,
        );
        return `---\n\n${label(tag)} ${copy()}\n\n---\n\n${body}\n\n${codeLabel(closer)}`;
      }

      if (meta.messageType === "summary") {
        const tag = fit(
          [`${MARK.summary} ${summaryKind()}`, volume(markdown), readingTime(markdown)],
          tagWidth,
        );
        return `${label(tag)}${copySuffix()}\n\n${dimOn ? dimBody(body) : body}`;
      }

      if (meta.messageType === "custom") {
        const tag = fit([customKind(), volume(markdown)], meta.availableWidth);
        return `${label(tag)}${copySuffix()}\n\n${body}`;
      }

      if (meta.messageType === "changelog") {
        const tag = fit([`${MARK.agent} what's new`, volume(markdown)], meta.availableWidth);
        return `${label(tag)}${copySuffix()}\n\n${body}`;
      }

      return body;
    },
    {
      messageTypes: ["user", "assistant", "assistant-thinking", "custom", "summary", "changelog"],
    },
  );

  // 2. Tool rows ---------------------------------------------------------
  const resolve: ToolRendererResolver = (toolName, next) => {
    const base = next();
    const family = familyOf(toolName);

    // Built-in rows keep their bodies — diffs, previews, syntax highlighting and
    // the `Took 4.2s` footer — but the header becomes ours: glyph, family and a
    // live status. The native `renderCall` still runs because it starts the
    // row's clock in `context.state`; only its visual is dropped.
    if (base?.renderCall || base?.renderResult) {
      if (!toolsOn) return base;
      return {
        ...(base.renderShell ? { renderShell: base.renderShell } : {}),
        renderCall(args, theme, context) {
          try {
            base.renderCall?.(args, theme, context);
          } catch {
            // A broken native call renderer must not take the header with it.
          }
          return new Text(
            callHeader(theme, family, toolName, args, context as unknown as ContextLike),
            0,
            0,
          );
        },
        renderResult(result, options, theme, context) {
          if (base.renderResult) return base.renderResult(result, options, theme, context);
          return resultComponent(
            theme,
            family,
            result as unknown as ResultLike,
            options as unknown as OptionsLike,
            context as unknown as ContextLike,
          );
        },
      };
    }

    const name = shortToolName(toolName, family);
    return {
      renderCall(args, theme) {
        // `web_search` already names its family; do not stutter it twice.
        const sameFamily = name.toLowerCase().startsWith(family.label);
        const head = paint(theme, family.hue, `${family.glyph} ${sameFamily ? name : family.label}`, true);
        const subject = sameFamily || name === family.label ? "" : theme.fg("muted", ` ${name}`);
        const tail = summariseArgs(args);
        return new Text(`${head}${subject}${tail ? ` ${theme.fg("dim", `· ${tail}`)}` : ""}`, 0, 0);
      },
      renderResult(result, options, theme, context) {
        return resultComponent(
          theme,
          family,
          result as unknown as ResultLike,
          options as unknown as OptionsLike,
          context as unknown as ContextLike,
        );
      },
    };
  };
  pi.registerToolRenderer(resolve);

  // 3. Live classifier feeds ---------------------------------------------
  pi.on("message_update", (event) => {
    const message = event.message as unknown as { role?: string; content?: unknown };
    if (message?.role !== "assistant") return;
    rememberLive(message.content);
  });

  pi.on("message_end", (event) => {
    const message = event.message as unknown as { role?: string; content?: unknown };
    if (message?.role !== "assistant") return;
    rememberAll(message.content);
  });

  // 4. Turn clock and summary/skill markers ------------------------------
  pi.on("turn_start", () => {
    turnStartedAt = Date.now();
    turnEndedMs = undefined;
  });

  pi.on("turn_end", () => {
    if (turnStartedAt !== undefined) turnEndedMs = Date.now() - turnStartedAt;
  });

  // A summary block carries no type of its own: compaction and branch summaries
  // reach the transformer as the same surface, so the event that produced it
  // names it. The marker expires, so a stale note cannot relabel a later one.
  pi.on("session_compact", () => {
    summaryNote = { kind: "compaction", at: Date.now() };
  });

  // pi-skill announces the block it is about to expand; without it an expanded
  // skill body and an arbitrary custom message are indistinguishable.
  pi.events.on("chat:skill", (data) => {
    const name = (data as { name?: unknown } | undefined)?.name;
    skillNote = { name: typeof name === "string" ? name : "", at: Date.now() };
  });

  // 5. Session lifecycle -------------------------------------------------
  pi.on("session_start", async (_event, ctx) => {
    tagsOn = flag("chat", true);
    dimOn = flag("chat-dim", true);
    toolsOn = flag("chat-tools", true);
    turnStartedAt = undefined;
    turnEndedMs = undefined;
    summaryNote = undefined;
    skillNote = undefined;
    rebuild(ctx);
    if (!ctx.hasUI || ctx.mode !== "tui") return;
    try {
      ctx.ui.setHiddenThinkingLabel(`${MARK.thinking} thinking…`);
    } catch {
      // older host without the label override
    }
  });

  pi.on("session_tree", async (_event, ctx) => {
    summaryNote = { kind: "branch", at: Date.now() };
    rebuild(ctx);
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    if (!ctx.hasUI) return;
    try {
      ctx.ui.setHiddenThinkingLabel(undefined);
    } catch {
      // ignore
    }
  });
}
