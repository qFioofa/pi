import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  CustomEditor,
  getAgentDir,
  loadProjectContextFiles,
} from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionContext, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import {
  HStack,
  Key,
  isViewportTUI,
  matchesKey,
  parseColor,
  truncateToWidth,
  visibleWidth,
  type Color,
  type Component,
  type KeyId,
  type OverlayHandle,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
  FEATURES,
  applyState,
  featureEnabled,
  loadState,
  mcpServerCount,
  mcpServerInfos,
  probeMcpServers,
  readCpuLoad,
  readRam,
  resolveSessionProfile,
  saveState,
  setHostProfile,
  scopeLabel,
  type FeatureDef,
  type FeatureId,
  type TrimProfile,
} from "../_shared/features.ts";
import { SANDBOX_ROOT, isSandboxed } from "../_shared/sandbox.ts";
import { arrowAlias } from "../_shared/keys.ts";
import {
  CRIMSON,
  G,
  accent,
  cursorMark,
  tag,
} from "../_shared/glyphs.ts";
import {
  OC,
  dot,
  fit,
  heading,
  hintRow,
  kv,
  oc,
  railRow,
  type Hint,
  type OcColor,
} from "../_shared/opencode.ts";
import { cardLines, selectOverlay } from "../_shared/overlay.ts";
import { compactAt, ctxMeter, ctxShare, ctxTone } from "../_shared/ctx.ts";
import { catFrameRich, type CatTone } from "../_shared/cat.ts";
import { bindLeader, openLeader, registerLeader } from "../_shared/leader.ts";
import { installQuietMainScreen } from "../_shared/main-screen.ts";

const PLANTUML_SCHEMA = Type.Object({
  source: Type.String({ description: "PlantUML source text" }),
  name: Type.Optional(Type.String({ description: "Output file name without extension" })),
  format: Type.Optional(Type.String({ description: "svg or png (default svg)" })),
});

const ASK_SCHEMA = Type.Object({
  question: Type.String({ description: "Question to ask the user" }),
  options: Type.Array(Type.String(), {
    minItems: 2,
    maxItems: 6,
    description: "Answer options, most relevant first",
  }),
});

const PROFILE_ORDER: TrimProfile[] = ["off", "plan", "read", "strict"];

const MODE_LABELS: Record<TrimProfile, string> = {
  off: "build",
  strict: "strict",
  read: "read",
  plan: "plan",
};

function modeLabel(profile: TrimProfile): string {
  return MODE_LABELS[profile] ?? profile;
}

const MODE_HEX: Record<TrimProfile, string> = {
  off: OC.green,
  plan: OC.cyan,
  read: OC.yellow,
  strict: OC.red,
};

const MODE_HINT: Record<TrimProfile, string> = {
  off: "all tools, writes anywhere",
  plan: "bash + /tmp/pi writes",
  read: "read + edits in /tmp/pi",
  strict: "core + enabled, /tmp/pi",
};

const THINKING_COLOR: Record<string, ThemeColor> = {
  off: "thinkingOff",
  minimal: "thinkingMinimal",
  low: "thinkingLow",
  medium: "thinkingMedium",
  high: "thinkingHigh",
  xhigh: "thinkingXhigh",
  max: "thinkingMax",
};
type RunState = "idle" | "thinking" | "working" | "done" | "error";

const RAIL_WIDTH = 24;
const SIDE_WIDTH = 32;
const RAIL_MIN_COLS = 120;
const SIDE_MIN_COLS = 100;
/**
 * The left rail is off in this build: the column is not laid out and its keys
 * stay inert. The panel itself is untouched — `railRender`, `navRows`, the
 * category overlay and `/chatbar` all remain — so `PI_RAIL=1` brings it back
 * without a code change.
 */
const RAIL_ENABLED = process.env.PI_RAIL === "1";

/**
 * Right-hand subagents column. It is not a static panel: it appears only while
 * the session has agents (running, queued, or finished within `AGENT_KEEP_MS`)
 * and the terminal is wide enough that the chat still gets a usable column.
 */
const AGENT_WIDTH = 30;
const AGENT_MIN_COLS = 128;
/** A finished agent keeps its row for this long, then the column disappears. */
export const AGENT_KEEP_MS = 5 * 60_000;
/** How often live record details (ctx%, turns, cost) are pulled for the panel. */
const AGENT_DETAIL_MS = 500;
/**
 * How often an idle sidebar gets a real frame. `requestRender()` re-renders the
 * whole layout tree (chat, rail, sidebar, editor), so a 160 ms tick for the
 * live cpu/ram numbers kept pi at ~11% CPU on an idle session. Animations still
 * run at `SPIN_MS`; only the "nothing is animating" case is throttled.
 */
const SIDE_TICK_MS = 1000;

const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPIN_MS = 160;
/** How often http MCP servers are re-probed for the sidebar dots. */
const MCP_PROBE_MS = 60_000;
/** How long the floating chip expands after a session or branch change. */
const PILL_REVEAL_MS = 4000;
/** How often `git status` is re-read for the dirty marker on the chip. */
const PILL_GIT_MS = 20_000;

const RUN_TONE: Record<RunState, OcColor> = {
  idle: "muted",
  thinking: "blue",
  working: "accent",
  done: "green",
  error: "red",
};

const RUN_LABEL: Record<RunState, string> = {
  idle: "idle",
  thinking: "thinking",
  working: "working",
  done: "done",
  error: "error",
};

const CAT_LABEL: Record<RunState, string> = {
  idle: "curl",
  thinking: "yarn",
  working: "laps",
  done: "purr",
  error: "bristle",
};

/**
 * Layer -> palette. `fur` is the run-state tone (so the cat still reports
 * idle/thinking/working/done/error at a glance); everything else is a fixed
 * accent, which is what keeps the eye, the yarn and the bowl from dissolving
 * into the silhouette.
 */
const CAT_TONE: Record<Exclude<CatTone, "fur">, OcColor> = {
  ink: "accent",
  shadow: "border",
  prop: "gold",
  yarn: "coral",
  thread: "muted",
  bowl: "violet",
};

/** Mode chip: mode color in the foreground, no filled background. */
function modeChip(theme: Theme, profile: TrimProfile, width = 0, active = true): string {
  const label = modeLabel(profile).padEnd(width);
  return theme.style(`[${label}]`, {
    fg: parseColor(MODE_HEX[profile]),
    bold: active,
  });
}

type EditorArgs = ConstructorParameters<typeof CustomEditor>;

/**
 * Opencode-style input: rounded frame, a labeled top border, a `❯` prompt
 * gutter and a running-mode label. Extends the app editor so keybindings,
 * history, autocomplete and submit keep working.
 */
class BoardEditor extends CustomEditor {
  private readonly labelOf: () => string;
  private readonly profileOf: () => TrimProfile;
  private readonly themeOf: () => Theme | undefined;
  private readonly cycleMode: () => void;

  constructor(
    tui: EditorArgs[0],
    theme: EditorArgs[1],
    keybindings: EditorArgs[2],
    labelOf: () => string,
    profileOf: () => TrimProfile,
    themeOf: () => Theme | undefined,
    cycleMode: () => void,
  ) {
    super(tui, theme, keybindings);
    this.labelOf = labelOf;
    this.profileOf = profileOf;
    this.themeOf = themeOf;
    this.cycleMode = cycleMode;
  }

  handleInput(data: string): void {
    // Tab cycles the mode even when a message is already typed; an open
    // autocomplete menu keeps Tab for accepting its selection.
    if (matchesKey(data, Key.tab) && !this.isShowingAutocomplete()) {
      this.cycleMode();
      return;
    }
    super.handleInput(data);
  }

  render(width: number): string[] {
    if (width < 12) return super.render(width);
    const total = width;
    const inner = total - 6;
    const base = super.render(inner);
    if (base.length < 2) return base;

    const theme = this.themeOf();
    const modeColor = parseColor(MODE_HEX[this.profileOf()]);
    // No panel fill: the input box sits on the same background as the chat,
    // the mode shows only in the frame/prompt color.
    const bg = oc("bg");
    const tint = (text: string, bold = false): string =>
      theme ? theme.style(text, { fg: modeColor, bg, bold }) : text;
    const body = (text: string): string => (theme ? theme.style(text, { bg }) : text);

    const auto =
      (this as unknown as { renderedAutocompleteHeight?: number }).renderedAutocompleteHeight ?? 0;
    const bottom = Math.max(1, base.length - 1 - auto);
    const out: string[] = [];

    const label = ` ${this.labelOf()} `;
    const dash = Math.max(0, total - 2 - visibleWidth(label) - 1);
    out.push(tint("╭─") + tint(label, true) + tint("─".repeat(dash) + "╮"));

    for (let index = 1; index < bottom; index += 1) {
      const prompt = index === 1 ? tint("❯ ", true) : body("  ");
      out.push(tint("│ ") + prompt + body(base[index]) + tint(" │"));
    }

    out.push(tint("╰" + "─".repeat(Math.max(0, total - 2)) + "╯"));

    for (let index = bottom + 1; index < base.length; index += 1) {
      out.push(body(fit(base[index], total)));
    }
    return out;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    return super.handleMouse({
      ...event,
      x: Math.max(0, event.x - 4),
      width: Math.max(1, event.width - 6),
    });
  }
}

function safeName(value: string | undefined): string {
  const cleaned = (value ?? "diagram").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "diagram";
}

function formatTokens(value: number): string {
  if (!Number.isFinite(value)) return "n/a";
  const short = (scaled: number): string => scaled.toFixed(1).replace(/\.0$/, "");
  if (value >= 1_000_000) return `${short(value / 1_000_000)}m`;
  if (value >= 1_000) return `${short(value / 1_000)}k`;
  return String(Math.round(value));
}

function formatCost(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "$0";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(3)}`;
}

function formatMb(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "n/a";
  if (value >= 1024) return `${(value / 1024).toFixed(1)}g`;
  return `${Math.round(value)}m`;
}

interface PillPart {
  plain: string;
  styled: string;
  /** Narrow terminals drop these first, right to left. */
  droppable: boolean;
}

/** `subagents:*` statuses plus the terminal ones the package reports. */
type AgentStatus = "queued" | "running" | "steered" | "completed" | "aborted" | "stopped" | "error";

const AGENT_ACTIVE = new Set<string>(["queued", "running", "steered"]);

/**
 * One row of the right-hand subagents column, built from the
 * `@tintinweb/pi-subagents` event bus plus its manager registry (live ctx%,
 * turns and compactions live on the record, not on the lifecycle events).
 */
export interface AgentView {
  id: string;
  type: string;
  description: string;
  status: AgentStatus | string;
  depth: number;
  startedAt: number;
  completedAt?: number;
  durationMs: number;
  toolUses: number;
  turns: number;
  tokens: number;
  cost: number;
  compactions: number;
  ctxPercent: number | null;
  model?: string;
  thinking?: string;
  parentAgentId?: string;
  workflowId?: string;
  result?: string;
  error?: string;
  updatedAt: number;
}

/** The subset of the agent-event payload this panel reads. */
interface AgentEventPayload {
  id?: string;
  type?: string;
  description?: string;
  status?: string;
  depth?: number;
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
  toolUses?: number;
  tokens?: { total?: number };
  usage?: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    totalTokens?: number;
    cost?: { total?: number };
  };
  compactionCount?: number;
  model?: string;
  thinking?: string;
  parentAgentId?: string;
  workflowId?: string;
  result?: string;
  error?: string;
}

function agentStatusTone(status: string): OcColor {
  switch (status) {
    case "running":
      return "accent";
    case "queued":
      return "cyan";
    case "steered":
      return "blue";
    case "completed":
      return "green";
    case "error":
      return "red";
    case "aborted":
      return "yellow";
    default:
      return "muted";
  }
}

/** Status mark: a spinner while the agent works, a check when it is done. */
function agentStatusMark(status: string): string {
  if (status === "running" || status === "steered") {
    return SPIN[Math.floor(Date.now() / SPIN_MS) % SPIN.length] || "*";
  }
  if (status === "queued") return G.off || "○";
  if (status === "completed") return G.check || "✓";
  if (status === "error") return G.cross || "✕";
  return G.off || "○";
}

/**
 * `globalThis[Symbol.for("pi-subagents:manager")]` — the package's documented
 * cross-package singleton. Optional by design: absent when the package is not
 * installed or this session filtered it out, and then the panel simply keeps
 * the event-only fields.
 */
function subagentsManager(): { getRecord?: (id: string) => unknown } | undefined {
  try {
    return (globalThis as Record<symbol, unknown>)[Symbol.for("pi-subagents:manager")] as
      | { getRecord?: (id: string) => unknown }
      | undefined;
  } catch {
    return undefined;
  }
}

/** Fixed width so the chip does not jitter while the turn timer ticks. */
function elapsedLabel(ms: number): string {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)}s`.padEnd(5);
  if (seconds < 60) return `${Math.round(seconds)}s`.padEnd(5);
  return `${Math.floor(seconds / 60)}m${String(Math.round(seconds % 60)).padStart(2, "0")}s`;
}

const GROUP_LABELS: Record<string, string> = {
  f: "Context",
  u: "Status",
  i: "Agents",
  w: "Web",
  c: "Code",
  d: "MCP",
  p: "PlantUML",
  t: "Trim",
};

/** Short rail captions: the rail is only `RAIL_WIDTH` columns wide. */
const RAIL_LABELS: Record<string, string> = {
  f: "context",
  u: "status",
  i: "agents",
  w: "web",
  c: "code",
  d: "mcp",
  p: "plantuml",
  t: "trim",
};

function messageText(content: unknown): string {
  if (typeof content === "string") return content.replace(/\s+/g, " ").trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (!part || typeof part !== "object") return "";
      const item = part as { type?: string; text?: unknown };
      return item.type === "text" ? String(item.text ?? "") : "";
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function flowLine(theme: Theme, current: TrimProfile): string {
  const arrow = G.forward ? theme.style(` ${G.forward} `, { fg: CRIMSON, bold: true }) : " ";
  const back = G.back ? theme.style(` ${G.back}`, { fg: CRIMSON, bold: true }) : "";
  return (
    PROFILE_ORDER.map((profile) => modeChip(theme, profile, 0, profile === current)).join(arrow) +
    back
  );
}

function graphLines(theme: Theme, currentMode: TrimProfile): string[] {
  const lines: string[] = [];
  PROFILE_ORDER.forEach((profile, index) => {
    const current = profile === currentMode;
    const marker = current ? theme.style(G.marker, { fg: CRIMSON, bold: true }) : " ";
    const name = modeChip(theme, profile, 0, current);
    const gap = " ".repeat(Math.max(0, 18 - visibleWidth(name)));
    lines.push(` ${marker} ${name}${gap} ${theme.fg("muted", MODE_HINT[profile])}`);
    if (index < PROFILE_ORDER.length - 1) {
      lines.push(theme.style(`   ${G.line}`, { fg: CRIMSON }));
      lines.push(
        `${theme.style(`   ${G.down}`, { fg: CRIMSON })} ${theme.fg("dim", tag(G.next, "tab"))}`,
      );
    }
  });
  lines.push(theme.style(`   ${G.line}`, { fg: CRIMSON }));
  lines.push(
    `${theme.style(`   ${G.back}`, { fg: CRIMSON })} ${theme.fg("dim", tag(G.next, "tab back to build"))}`,
  );
  return lines;
}

/**
 * Live subagents model for the right-hand column.
 *
 * `@tintinweb/pi-subagents` publishes every agent on the in-process bus
 * (`subagents:created|started|steered|completed|failed|compacted|usage`) and
 * keeps the live record in `globalThis[Symbol.for("pi-subagents:manager")]`.
 * Events carry the lifecycle and lifetime spend; the record adds what the
 * events do not: the current ctx% and assistant-message count. Both surfaces
 * are optional — without the package nothing arrives and the column never
 * shows, so nothing here probes for it.
 */
export function liveAgentViews(views: Map<string, AgentView>, now: number): AgentView[] {
  for (const [id, view] of views) {
    if (AGENT_ACTIVE.has(view.status)) continue;
    const ended = view.completedAt ?? view.updatedAt;
    if (now - ended > AGENT_KEEP_MS) views.delete(id);
  }
  const active = (view: AgentView) => (AGENT_ACTIVE.has(view.status) ? 0 : 1);
  return [...views.values()].sort(
    (a, b) =>
      active(a) - active(b) || (b.completedAt ?? b.startedAt) - (a.completedAt ?? a.startedAt),
  );
}

/**
 * Pull live record details for rows the events alone cannot fill. `getRecord`
 * answers only for this session's own agents, so nested children keep their
 * event fields — the package hides them from top-level surfaces anyway.
 * Returns the next allowed probe time.
 */
export function enrichAgentViews(
  views: Map<string, AgentView>,
  enrichedAt: number,
  manager: { getRecord?: (id: string) => unknown } | undefined,
  now: number,
): number {
  if (now - enrichedAt < AGENT_DETAIL_MS) return enrichedAt;
  if (!manager?.getRecord) return now;
  for (const view of views.values()) {
    let record: unknown;
    try {
      record = manager.getRecord(view.id);
    } catch {
      continue;
    }
    if (!record || typeof record !== "object") continue;
    const rec = record as {
      lifetimeUsage?: { input?: number; output?: number; cacheWrite?: number; cost?: number };
      compactionCount?: number;
      session?: {
        getSessionStats?: () => {
          assistantMessages?: number;
          contextUsage?: { percent?: number | null };
        };
      };
    };
    const usage = rec.lifetimeUsage;
    if (usage) {
      const total =
        Number(usage.input ?? 0) + Number(usage.output ?? 0) + Number(usage.cacheWrite ?? 0);
      if (total > view.tokens) view.tokens = total;
      const cost = Number(usage.cost ?? 0) || 0;
      if (cost > view.cost) view.cost = cost;
    }
    if (typeof rec.compactionCount === "number") {
      view.compactions = Math.max(view.compactions, rec.compactionCount);
    }
    let stats:
      | { assistantMessages?: number; contextUsage?: { percent?: number | null } }
      | undefined;
    try {
      stats = rec.session?.getSessionStats?.();
    } catch {
      stats = undefined;
    }
    if (!stats) continue;
    if (typeof stats.assistantMessages === "number") {
      view.turns = Math.max(view.turns, stats.assistantMessages);
    }
    const percent = stats.contextUsage?.percent;
    view.ctxPercent = typeof percent === "number" ? percent : null;
  }
  return now;
}

/** Merge one `subagents:*` event into the row map; true when it changed a row. */
export function ingestAgentEvent(
  views: Map<string, AgentView>,
  channel: string,
  data: unknown,
  now: number = Date.now(),
): boolean {
  if (!data || typeof data !== "object") return false;
  const event = data as AgentEventPayload;
  if (!event.id) return false;
  let view = views.get(event.id);
  if (!view) {
    view = {
      id: event.id,
      type: event.type ?? "agent",
      description: event.description ?? "",
      status: event.status ?? "running",
      depth: event.depth ?? 1,
      startedAt: event.startedAt ?? now,
      durationMs: 0,
      toolUses: 0,
      turns: 0,
      tokens: 0,
      cost: 0,
      compactions: 0,
      ctxPercent: null,
      updatedAt: now,
    };
    views.set(event.id, view);
  }
  if (event.type) view.type = event.type;
  if (event.description) view.description = event.description;
  if (event.status) view.status = event.status;
  if (event.depth != null) view.depth = event.depth;
  if (event.startedAt != null) view.startedAt = event.startedAt;
  if (event.completedAt != null) view.completedAt = event.completedAt;
  if (event.durationMs != null) view.durationMs = event.durationMs;
  if (event.toolUses != null) view.toolUses = event.toolUses;
  if (event.compactionCount != null) {
    view.compactions = Math.max(view.compactions, event.compactionCount);
  }
  if (channel === "subagents:usage") {
    // Per-message spend: accumulate the display total (cacheRead excluded, as
    // in the package's own `tokens`) plus that one message's cost.
    const u = event.usage;
    const delta = Number(u?.input ?? 0) + Number(u?.output ?? 0) + Number(u?.cacheWrite ?? 0);
    if (delta > 0) view.tokens += delta;
    const deltaCost = Number(u?.cost?.total ?? 0) || 0;
    if (deltaCost > 0) view.cost += deltaCost;
  } else {
    // Lifecycle events carry cumulative spend: never move a figure backwards.
    const tokens = event.tokens?.total;
    if (typeof tokens === "number" && tokens > view.tokens) view.tokens = tokens;
    const cost = Number(event.usage?.cost?.total ?? 0) || 0;
    if (cost > view.cost) view.cost = cost;
  }
  if (event.model) view.model = event.model;
  if (event.thinking) view.thinking = event.thinking;
  if (event.parentAgentId) view.parentAgentId = event.parentAgentId;
  if (event.workflowId) view.workflowId = event.workflowId;
  if (event.result != null) view.result = event.result;
  if (event.error != null) view.error = event.error;
  // One `subagents:usage` per assistant message: the closest count to the
  // package widget's turn counter, available for nested agents too.
  if (channel === "subagents:usage") view.turns += 1;
  if (view.completedAt != null) view.durationMs = view.completedAt - view.startedAt;
  view.updatedAt = now;
  return true;
}

/** One agent as a short block: name, status/turns, tokens/ctx%/compactions. */
export function agentRowLines(theme: Theme, view: AgentView, cell: number): string[] {
  const active = AGENT_ACTIVE.has(view.status);
  const tone = agentStatusTone(view.status);
  const mark = agentStatusMark(view.status);
  const indent = view.depth > 1 ? "  " : "";
  const title = theme.style(`${G.cog || "✦"} ${view.type}`, {
    fg: oc(active ? "text" : "muted"),
    bold: true,
  });
  const status = theme.style(`${mark} ${view.status}`, { fg: oc(tone), bold: active });
  const turns =
    view.turns > 0
      ? theme.style(` ${G.forward || "→"} ${view.turns} turns`, { fg: oc("muted") })
      : "";
  const tokens = view.tokens > 0 ? formatTokens(view.tokens) : "—";
  const pctTone =
    view.ctxPercent == null
      ? "muted"
      : view.ctxPercent >= 85
        ? "red"
        : view.ctxPercent >= 70
          ? "yellow"
          : "text";
  const pct = view.ctxPercent == null ? "" : ` · ${Math.round(view.ctxPercent)}%`;
  const compact = view.compactions > 0 ? ` ↻${view.compactions}` : "";
  const figures = `${theme.style(tokens, { fg: oc("muted") })}${theme.style(pct, {
    fg: oc(pctTone),
  })}${theme.style(compact, { fg: oc("muted") })}`;
  const lines = [
    fit(`${indent}${title}`, cell),
    fit(`  ${status}${turns}`, cell),
    fit(`  ${figures}`, cell),
  ];
  if (view.description) {
    lines.push(fit(`  ${theme.style(view.description, { fg: oc("dim") })}`, cell));
  }
  return lines;
}

/** Right column: live subagents, row budget from the terminal height. */
export function agentColumnLines(
  theme: Theme,
  width: number,
  rows: number,
  views: AgentView[],
): string[] {
  const inner = Math.max(1, width - 1);
  const gutter = theme.style("│", { fg: oc("border") });
  const lines: string[] = [];
  const push = (value: string) => lines.push(fit(` ${value}`, inner));
  const active = views.filter((view) => AGENT_ACTIVE.has(view.status)).length;
  push(
    heading(
      theme,
      `agents · ${active > 0 ? `${active}/${views.length}` : views.length}`,
      inner - 1,
    ),
  );
  if (views.length === 0) {
    push(theme.style("no subagents", { fg: oc("muted") }));
    return lines.map((line) => `${gutter}${line}`);
  }
  const cell = Math.max(1, inner - 1);
  const budget = Math.max(4, rows - 2);
  let used = 1;
  let shown = 0;
  for (const view of views) {
    const block = agentRowLines(theme, view, cell);
    if (used + block.length + 1 > budget) break;
    for (const line of block) push(line);
    push("");
    used += block.length + 1;
    shown += 1;
  }
  if (shown < views.length) {
    push(
      theme.style(`+${views.length - shown} more · ${tag(G.cog, "/agent")}`, { fg: oc("muted") }),
    );
  }
  return lines.map((line) => `${gutter}${line}`);
}

/** Full record for one agent, in the same vocabulary as the sidebar. */
export function agentDetailLines(theme: Theme, view: AgentView): string[] {
  const now = Date.now();
  const lines: string[] = [];
  lines.push(accent(theme, `${tag(G.cog, "AGENT")} · ${view.type}`));
  lines.push(theme.fg("text", view.description || "no description"));
  lines.push("");
  const row = (label: string, value: string, color?: Color) =>
    lines.push(kv(theme, label, value, color));
  row("status", view.status, oc(agentStatusTone(view.status)));
  row("id", view.id);
  if (view.depth > 1) row("depth", String(view.depth));
  if (view.parentAgentId) row("parent", view.parentAgentId);
  if (view.workflowId) row("workflow", view.workflowId);
  if (view.model) row("model", `${view.model}${view.thinking ? ` · ${view.thinking}` : ""}`);
  row("turns", String(view.turns));
  row("tools", String(view.toolUses));
  row("tokens", formatTokens(view.tokens));
  if (view.cost > 0) row("cost", formatCost(view.cost));
  if (view.ctxPercent != null) row("ctx", `${Math.round(view.ctxPercent)}%`);
  if (view.compactions > 0) row("compact", `${view.compactions} ↻`);
  const ms = view.completedAt != null ? view.durationMs : now - view.startedAt;
  row("time", elapsedLabel(ms).trim());
  if (view.error) lines.push("", theme.style(`error: ${view.error}`, { fg: oc("red") }));
  if (view.result) {
    const excerpt = view.result.split("\n").slice(0, 6).join("\n");
    lines.push("", theme.fg("muted", excerpt));
  }
  lines.push("", theme.fg("dim", `${G.enter || "enter"} close · esc close`));
  return lines;
}

export default function piBoard(pi: ExtensionAPI) {
  installQuietMainScreen();
  let state = loadState();
  let recorded: TrimProfile | undefined;
  let lastCtx: ExtensionContext | undefined;
  let sessionCost = 0;
  let usageSeen = 0;
  // Current turn only: reset on `agent_start`, kept after `agent_end` so the
  // last turn stays readable until the next one starts.
  let turnTokens = 0;
  let turnCost = 0;
  let lastTurnMs = 0;
  let branchName = "—";
  let uiTui: TUI | undefined;
  let uiTheme: Theme | undefined;
  let boardEditor: BoardEditor | undefined;
  let layoutRoot: Component | undefined;
  let layoutColumns: Component | undefined;
  let layoutOriginal: Component | undefined;
  let layoutSidebar: Component | undefined;
  let layoutRail: Component | undefined;
  let layoutAgents: Component | undefined;
  let menuVisible = true;
  let sideVisible = true;
  let chatVisible = true;
  let inputUnsubscribe: (() => void) | undefined;
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  let sideTickAt = 0;
  let mcpTimer: ReturnType<typeof setInterval> | undefined;
  let runTransient: { state: RunState; until: number } | undefined;
  let agentActive = false;
  let toolActive = 0;
  let thinkingActive = false;
  let lastUser = "";
  let lastAssistant = "";
  let messageCount = 0;
  let resourceCounts = { rules: 0, skills: 0, prompts: 0 };
  let contextProbed = false;
  let sessionName = "";
  let footerHidden = false;
  let categoryCursor = 0;

  /** Live subagents for the right-hand column, keyed by agent id. */
  const agentViews = new Map<string, AgentView>();
  let agentEnrichedAt = 0;
  let agentUnsubscribes: Array<() => void> = [];

  /**
   * Single source of truth for the left rail column: never laid out unless
   * `PI_RAIL=1`, and only when the terminal is wide (and tall) enough for it.
   * Everything else — rendering, nav rows, `[`/`]`, `/chatbar` — keys off this.
   */
  function railFits(width: number, height: number): boolean {
    return RAIL_ENABLED && chatVisible && width >= RAIL_MIN_COLS && height >= 30;
  }

  // Floating project window (non-capturing overlay, pinned above the session).
  let pillText = "";
  let pillTop = "";
  let pillBottom = "";
  let pillWidth = 0;
  let pillOffset = 0;
  let pillHandle: OverlayHandle | undefined;
  let sessionRevealUntil = 0;
  let turnStart = 0;
  // Whole task, not one turn: starts on the user prompt, survives the internal
  // `turn_start`/tool resets and stops on `agent_end`, then stays readable.
  let taskStart = 0;
  let lastTaskMs = 0;
  let branchDirty = false;
  let mcpAlarms = 0;
  let gitTimer: ReturnType<typeof setInterval> | undefined;
  const pillComponent: Component = {
    render: () => [pillTop, pillText, pillBottom],
    invalidate: () => {},
  };

  function updateSessionStats(ctx: ExtensionContext) {
    try {
      const entries = (ctx.sessionManager as { getEntries?: () => unknown[] })?.getEntries?.() ?? [];
      if (entries.length < usageSeen) {
        usageSeen = 0;
        sessionCost = 0;
        lastUser = "";
        lastAssistant = "";
        messageCount = 0;
      }
      for (let index = usageSeen; index < entries.length; index += 1) {
        const entry = entries[index] as {
          type?: string;
          message?: { role?: string; content?: unknown };
          usage?: {
            input?: number;
            output?: number;
            cacheRead?: number;
            cacheWrite?: number;
            totalTokens?: number;
            cost?: { total?: number };
          };
        };
        const billed = Number(entry?.usage?.input ?? 0) + Number(entry?.usage?.output ?? 0);
        const cost = Number(entry?.usage?.cost?.total ?? 0) || 0;
        sessionCost += cost;
        // History is replayed on session start, so only a live run feeds the
        // turn cells; otherwise the meter opens with the whole session in it.
        if (agentActive) {
          turnCost += cost;
          turnTokens += billed;
        }
        if (entry?.type !== "message" || !entry.message) continue;
        const role = entry.message.role;
        if (role !== "user" && role !== "assistant") continue;
        messageCount += 1;
        const text = messageText(entry.message.content);
        if (!text) continue;
        if (role === "user") lastUser = text;
        else lastAssistant = text;
      }
      usageSeen = entries.length;
      sessionName = ctx.sessionManager.getSessionName?.() ?? "";
      try {
        const options = (
          ctx as unknown as {
            getSystemPromptOptions?: () => {
              contextFiles?: unknown[];
              skills?: unknown[];
            };
          }
        ).getSystemPromptOptions?.();
        const commands = pi.getCommands() as Array<{ source?: string }>;
        if (!contextProbed) {
          contextProbed = true;
          try {
            // Same source the startup header lists: global + ancestor AGENTS.md files.
            resourceCounts.rules = loadProjectContextFiles({
              cwd: ctx.cwd,
              agentDir: getAgentDir(),
            }).length;
          } catch {
            resourceCounts.rules = 0;
          }
        }
        // The host only fills these once a prompt was built, so the disk probe and the
        // skill commands cover the window before the first turn.
        const hostRules = options?.contextFiles?.length ?? 0;
        const hostSkills = options?.skills?.length ?? 0;
        resourceCounts = {
          rules: hostRules > 0 ? hostRules : resourceCounts.rules,
          skills:
            hostSkills > 0
              ? hostSkills
              : commands.filter((command) => command.source === "skill").length,
          prompts: commands.filter((command) => command.source === "prompt").length,
        };
      } catch {
        // host without the resource APIs: keep the previous counts
      }
    } catch {
      sessionCost = 0;
    }
  }

  async function refreshBranch(ctx: ExtensionContext) {
    try {
      const [branch, status] = await Promise.all([
        pi.exec("git", ["branch", "--show-current"], { cwd: ctx.cwd, timeout: 2000 }),
        pi.exec("git", ["status", "--porcelain"], { cwd: ctx.cwd, timeout: 2000 }),
      ]);
      const next = branch.code === 0 ? branch.stdout.trim() || "detached" : "—";
      // A checkout is a session-level change: briefly expand the chip.
      if (branchName !== "—" && next !== branchName) revealSession(2000);
      branchName = next;
      branchDirty = status.code === 0 && status.stdout.trim() !== "";
    } catch {
      branchName = "—";
      branchDirty = false;
    }
    uiTui?.requestRender();
  }

  function groupRows() {
    return [...new Set(FEATURES.map((feature) => feature.group))].map((group) => {
      const features = FEATURES.filter((feature) => feature.group === group);
      const enabled = features.filter((feature) =>
        feature.id === "trim" ? state.profile !== "off" : featureEnabled(state, feature.id),
      ).length;
      return {
        group,
        label: GROUP_LABELS[group] ?? features[0]?.groupLabel ?? group,
        enabled,
        total: features.length,
      };
    });
  }

  /** Left-panel navigation rows: the session row plus the which-key groups. */
  function navRows() {
    return [
      {
        group: "session",
        label: "session",
        detail: String(messageCount),
        enabled: true,
      },
      ...groupRows().map((row) => ({
        group: row.group,
        label: RAIL_LABELS[row.group] ?? row.label.toLowerCase(),
        detail: `${row.enabled}/${row.total}`,
        enabled: row.enabled > 0,
      })),
    ];
  }

  // `PI_BOARD_STATE=idle|thinking|working|done|error` pins the activity state
  // so the rail and hint row can be inspected without driving the agent.
  const forcedState = process.env.PI_BOARD_STATE?.trim().toLowerCase();
  const RUN_STATES: RunState[] = ["idle", "thinking", "working", "done", "error"];

  function runState(ctx: ExtensionContext): RunState {
    if (forcedState && RUN_STATES.includes(forcedState as RunState)) return forcedState as RunState;
    if (runTransient && runTransient.until > Date.now()) return runTransient.state;
    if (toolActive > 0) return "working";
    if (!agentActive && ctx.isIdle()) return "idle";
    if (thinkingActive) return "thinking";
    return "working";
  }

  function setThinking(value: boolean, ctx: ExtensionContext) {
    if (thinkingActive === value) return;
    thinkingActive = value;
    refresh(ctx);
  }

  /** opencode activity cell: 1-cell spinner while running, dot when quiet. */
  function activityCell(theme: Theme, run: RunState): string {
    if (run === "thinking" || run === "working") {
      // Frame comes from the clock, so the rail and the sidebar never disagree.
      const frame = SPIN[Math.floor(Date.now() / SPIN_MS) % SPIN.length];
      return theme.style(`${frame || "*"} ${RUN_LABEL[run]}`, {
        fg: oc(RUN_TONE[run]),
        bold: true,
      });
    }
    return theme.style(`${G.on || "*"} ${RUN_LABEL[run]}`, {
      fg: oc(RUN_TONE[run]),
      bold: run !== "idle",
    });
  }

  /**
   * Overlays other than our passive pill own the keyboard; the pill must never
   * swallow the board's editor shortcuts (`[`, `]`, `space`, scroll keys).
   */
  function hasBlockingOverlay(): boolean {
    if (!uiTui) return false;
    const stack = (
      uiTui as unknown as {
        overlayStack?: Array<{ component?: Component; hidden?: boolean }>;
      }
    ).overlayStack;
    if (!stack) return uiTui.hasOverlay();
    return stack.some((entry) => !entry.hidden && entry.component !== pillComponent);
  }

  /** Expand the chip to full session details for a moment. */
  function revealSession(ms = PILL_REVEAL_MS) {
    sessionRevealUntil = Date.now() + ms;
  }

  /**
   * `⌂ project · session · ◔ 92k · ↪ main* · ⚙ 2 · ⠋ 2.4s ●` — one padded line.
   * Parts are ordered by importance and dropped right-to-left, so the project
   * and session names survive any terminal width.
   */
  function pillLine(room: number): { plain: string; styled: string } {
    const ctx = lastCtx;
    const theme = uiTheme;
    // The chip sits on the terminal background (no bubble fill), so its
    // interior blends with the chat instead of drawing a tinted curtain.
    const bg = oc("bg");
    const reveal = Date.now() < sessionRevealUntil;
    const project = ctx ? basename(ctx.cwd) || "~" : "~";
    const name = sessionName.trim() || "untitled";
    const run = ctx ? runState(ctx) : "idle";
    const sep = G.dot || "·";
    const spin = SPIN[Math.floor(Date.now() / SPIN_MS) % SPIN.length] || "*";
    const busy = run === "thinking" || run === "working";

    const paint = (text: string, fg: OcColor | Color, bold = false): string =>
      theme ? theme.style(text, { fg: typeof fg === "string" ? oc(fg) : fg, bg, bold }) : text;
    // Interior gaps must carry the chip background too: an unpainted space falls
    // back to the terminal background and punches black holes into the frame.
    const gap = paint(" ", "text");

    const parts: PillPart[] = [];
    const add = (plain: string, styled: string, droppable = true): void => {
      parts.push({ plain, styled, droppable });
    };

    // Project and session never degrade: they are the chip's reason to exist.
    const home = G.project || "⌂";
    add(
      `${home} ${project}`,
      `${paint(home, "accent", true)}${gap}${paint(project, "text", true)}`,
      false,
    );
    add(name, paint(name, run === "error" ? "red" : "muted"), false);

    // Context tokens always live on the chip: the rail/sidebar hide on narrow
    // terminals, and `context` only toggles the header/sidebar segments.
    const usage = ctx?.getContextUsage?.();
    if (usage?.tokens != null) {
      const tone = ctxTone(usage);
      const mark = G.context || "◔";
      const share = ctxShare(usage);
      // The chip keeps the meter short: five cells still fit next to the names.
      const meter = reveal ? ctxMeter(usage, 5) : null;
      const figures = reveal
        ? `${formatTokens(usage.tokens)}/${formatTokens(compactAt(usage.contextWindow))}${
            meter ? ` ${meter}` : ""
          }${share == null ? "" : ` ${share}%`}`
        : formatTokens(usage.tokens);
      add(`${mark} ${figures}`, `${paint(mark, "accent")}${gap}${paint(figures, tone)}`);
    }

    if (reveal) {
      add(
        `${G.msgs || "▸"} ${messageCount} msgs`,
        `${paint(G.msgs || "▸", "dim")}${gap}${paint(`${messageCount} msgs`, "muted")}`,
      );
    }

    if (state.enabled.status && branchName !== "—") {
      const label = `${branchName}${branchDirty ? "*" : ""}`;
      add(
        `${G.branch || "↪"} ${label}`,
        `${paint(G.branch || "↪", "dim")}${gap}${paint(label, branchDirty ? "yellow" : "muted")}`,
      );
    }

    if (state.enabled.status && toolActive > 0) {
      add(
        `${G.cog || "*"} ${String(toolActive).padEnd(2)}`,
        `${paint(G.cog || "*", "accent")}${gap}${paint(String(toolActive), "text")}`,
      );
    }

    if (state.enabled.status && busy && turnStart > 0) {
      const time = elapsedLabel(Date.now() - turnStart);
      add(`${spin} ${time}`, `${paint(spin, "accent")}${gap}${paint(time, "muted")}`);
    }

    // `Σ 12m30s` — the prompt → `agent_end` clock. Live while the agent works,
    // muted once the task is done so the finished total stays readable.
    const taskMs = taskStart > 0 ? Date.now() - taskStart : lastTaskMs;
    if (state.enabled.status && taskMs > 0) {
      const time = elapsedLabel(taskMs).trim();
      const live = taskStart > 0;
      add(
        `${G.sum || "Σ"} ${time}`,
        `${paint(G.sum || "Σ", live ? "accent" : "dim")}${gap}${paint(
          time,
          live ? "text" : "dim",
        )}`,
      );
    }

    // MCP alarms are loud on purpose: they survive the width squeeze.
    if (state.enabled.mcp && mcpAlarms > 0) {
      const label = `${G.mcp || "↪"} ${mcpAlarms}!`;
      add(label, paint(label, "red", true), false);
    }

    const runGlyph = busy
      ? spin
      : run === "done"
        ? G.check || "✓"
        : run === "error"
          ? G.cross || "×"
          : G.off || "○";
    add(runGlyph, paint(runGlyph, RUN_TONE[run], true), false);

    const join = (list: PillPart[]): { plain: string; styled: string } => {
      const plainSep = ` ${sep} `;
      const styledSep = theme ? theme.style(plainSep, { fg: oc("dim"), bg }) : plainSep;
      return {
        plain: ` ${list.map((part) => part.plain).join(plainSep)} `,
        styled: `${paint(" ", "text")}${list
          .map((part, index) => `${index === 0 ? "" : styledSep}${part.styled}`)
          .join("")}${paint(" ", "text")}`,
      };
    };

    let kept = parts;
    let out = join(kept);
    while (visibleWidth(out.plain) > room) {
      let index = -1;
      for (let cursor = kept.length - 1; cursor >= 0; cursor -= 1) {
        if (kept[cursor]?.droppable) {
          index = cursor;
          break;
        }
      }
      if (index < 0) break;
      kept = kept.filter((_, position) => position !== index);
      out = join(kept);
    }
    return out;
  }

  /**
   * Wrap the segments in a rounded, mode-colored frame. The chip is the only
   * floating window on the board, so it keeps a border while the rail and the
   * sidebar stay hairline-only.
   */
  function pillFrame(
    plain: string,
    styled: string,
    room: number,
  ): { top: string; content: string; bottom: string; width: number } {
    const theme = uiTheme;
    const bg = oc("bg");
    const color = parseColor(MODE_HEX[state.profile]);
    const paint = (text: string, fg: Color): string =>
      theme ? theme.style(text, { fg, bg }) : text;
    const inner = Math.min(Math.max(2, room - 2), Math.max(2, visibleWidth(plain)));
    // The ellipsis is painted too: truncateToWidth appends it after a reset, so a
    // bare "…" would land on the terminal background as a black cell.
    const body =
      visibleWidth(plain) > inner
        ? truncateToWidth(styled, inner, paint("…", oc("dim")), true)
        : styled;
    const fill = Math.max(0, inner - visibleWidth(body));
    const pad = theme ? theme.style(" ".repeat(fill), { bg }) : " ".repeat(fill);
    const bar = paint("│", color);
    return {
      top: paint(`╭${"─".repeat(inner)}╮`, color),
      content: `${bar}${body}${pad}${bar}`,
      bottom: paint(`╰${"─".repeat(inner)}╯`, color),
      width: inner + 2,
    };
  }

  /**
   * Pin the project name above the session: a non-capturing overlay anchored
   * top-center *of the chat column* (`offsetX` cancels the rail and the right
   * panels), so typing keeps going to the editor and the chip stays centred
   * while the chat scrolls or the rail/sidebar/agents hide on a narrow
   * terminal.
   */
  function syncProjectPill() {
    if (!uiTui || !lastCtx || lastCtx.mode !== "tui") return;
    // Only the three-column fullscreen layout has a stable top row to pin against.
    if (!isViewportTUI(uiTui) || uiTui.mode !== "fullscreen") return;
    const { columns, rows } = uiTui.terminal;
    // The chip is centred on the *chat* column, not on the terminal: the left
    // rail and the right panels shift the chat's centre by half the difference
    // of their widths, so `offsetX` moves the overlay by exactly that much.
    const leftWidth = railFits(columns, rows) ? RAIL_WIDTH : 0;
    const rightWidth =
      (sideVisible && columns >= SIDE_MIN_COLS ? SIDE_WIDTH : 0) +
      (agentColumnFits(columns, rows) ? AGENT_WIDTH : 0);
    const room = Math.max(12, columns - leftWidth - rightWidth - 2);
    // Two columns of the room belong to the frame, the rest to the segments.
    const { plain, styled } = pillLine(room - 2);
    const frame = pillFrame(plain, styled, room);
    pillTop = frame.top;
    pillText = frame.content;
    pillBottom = frame.bottom;
    const width = frame.width;
    const offsetX = Math.round((leftWidth - rightWidth) / 2);
    const resized = width !== pillWidth || offsetX !== pillOffset;
    pillWidth = width;
    pillOffset = offsetX;
    if (!pillHandle || resized) {
      pillHandle?.hide();
      pillHandle = uiTui.showOverlay(pillComponent, {
        nonCapturing: true,
        anchor: "top-center",
        offsetX,
        width,
        margin: { top: 0 },
        visible: (termWidth, termHeight) => termWidth >= 60 && termHeight >= 16,
      });
    }
    // Dialogs and pickers draw above the chip; hiding it keeps them readable.
    pillHandle.setHidden(hasBlockingOverlay());
  }

  /** Left rail: opencode-style vertical tabs (nVim which-key groups) + run state. */
  function railRender(theme: Theme, width: number, ctx: ExtensionContext): string[] {
    const run = runState(ctx);
    const inner = Math.max(1, width - 1);
    const gutter = theme.style("│", { fg: oc("border") });
    const lines: string[] = [];
    const push = (value: string) => lines.push(fit(value, inner));

    push(` ${activityCell(theme, run)}`);
    push(heading(theme, "", inner));
    const nav = navRows();
    categoryCursor = Math.min(Math.max(categoryCursor, 0), nav.length - 1);
    nav.forEach((row, index) => {
      push(
        railRow(
          theme,
          {
            index: String(index + 1),
            label: row.label,
            detail: row.detail,
            enabled: row.enabled,
            active: index === categoryCursor,
          },
          inner,
        ),
      );
    });
    push(heading(theme, "", inner));
    push(` ${modeChip(theme, state.profile)}`);

    const center = (value: string): string => {
      const clipped = truncateToWidth(value, inner, "…");
      const pad = Math.max(0, Math.floor((inner - visibleWidth(clipped)) / 2));
      return " ".repeat(pad) + clipped;
    };
    const rows = uiTui?.terminal.rows ?? 0;
    const cat = catFrameRich(run, Math.floor(Date.now() / SPIN_MS));
    const catRows = cat.lines.length + 2;
    if (rows > 0 && rows - 1 - lines.length >= catRows) {
      while (lines.length < rows - 1 - catRows) push("");
      push("");
      // Group runs of equal tone into styled spans: eyes, props, yarn and the
      // floor shadow ride on top of the run-state fur tone.
      const paint = (tone: CatTone): OcColor => (tone === "fur" ? RUN_TONE[run] : CAT_TONE[tone]);
      cat.lines.forEach((line, index) => {
        const tones = cat.tones[index] ?? [];
        let out = "";
        let start = 0;
        for (let col = 1; col <= line.length; col += 1) {
          const current = tones[col - 1] ?? "fur";
          if (col < line.length && (tones[col] ?? "fur") === current) continue;
          out += theme.style(line.slice(start, col), { fg: oc(paint(current)) });
          start = col;
        }
        push(center(out));
      });
      push(center(theme.style(`cat ${CAT_LABEL[run]}`, { fg: oc("muted") })));
    }
    if (rows > 0) while (lines.length < rows - 1) push("");
    return lines.map((line) => `${fit(line, inner)}${gutter}`);
  }

  /** Probe http MCP servers so the sidebar can tell green from red. */
  async function refreshMcp(ctx: ExtensionContext): Promise<void> {
    try {
      await probeMcpServers(mcpServerInfos(pi, ctx.cwd));
      // Read the states back after the probe: `mcpServerInfos` snapshots them.
      mcpAlarms = mcpServerInfos(pi, ctx.cwd).filter(
        (server) => server.state === "failed",
      ).length;
    } catch {
      // a failed probe leaves the previous state in place
    }
    uiTui?.requestRender();
  }

  /** Right sidebar: flat sections, hairline rules, no frames. */
  function sidebarRender(theme: Theme, width: number, ctx: ExtensionContext): string[] {
    const inner = Math.max(1, width - 1);
    const gutter = theme.style("│", { fg: oc("border") });
    const lines: string[] = [];
    const push = (value: string) => lines.push(fit(` ${value}`, inner));
    const rule = () => lines.push(fit(heading(theme, "", inner - 1), inner));
    const cell = Math.max(1, inner - 1);

    const run = runState(ctx);
    const usage = ctx.getContextUsage();
    const pct = ctxShare(usage);
    const used =
      usage?.tokens == null
        ? "n/a"
        : `${formatTokens(usage.tokens)}/${formatTokens(compactAt(usage.contextWindow))}`;
    const ctxColor = ctxTone(usage);
    const model =
      (ctx.model as { name?: string } | undefined)?.name ??
      (ctx.model as { id?: string } | undefined)?.id ??
      "model?";
    const thinking = pi.getThinkingLevel?.() ?? "off";
    const thinkingTone =
      theme.colors[
        thinking === "off" || thinking === "minimal"
          ? "muted"
          : THINKING_COLOR[thinking] ?? "muted"
      ];
    const mcpInfos = mcpServerInfos(pi, ctx.cwd);

    const queued = ctx.hasPendingMessages();
    push(
      `${activityCell(theme, run)}${
        queued ? ` ${theme.style(`${G.bullet || ">"} queued`, { fg: oc("yellow") })}` : ""
      }`,
    );
    rule();

    push(heading(theme, "session", inner - 1));
    push(
      truncateToWidth(
        `${theme.style("mode".padEnd(7), { fg: oc("muted") })} ${modeChip(theme, state.profile)}`,
        cell,
        "…",
        true,
      ),
    );
    push(kv(theme, "model", model, undefined, cell));
    push(kv(theme, "branch", branchDirty ? `${branchName}*` : branchName, undefined, cell));
    // The project name moved to the floating chip; keep the config scope visible here.
    push(kv(theme, "scope", scopeLabel(ctx), undefined, cell));
    push(kv(theme, "msgs", String(messageCount), undefined, cell));
    rule();

    push(heading(theme, "usage", inner - 1));
    push(
      kv(theme, "ctx", `${used}${pct == null ? "" : ` ${Math.round(pct)}%`}`, ctxColor, cell),
    );
    push(kv(theme, "cost", formatCost(sessionCost), undefined, cell));
    const turnMs = turnStart > 0 ? Date.now() - turnStart : lastTurnMs;
    const turnText =
      turnTokens > 0 || turnCost > 0
        ? `${formatTokens(turnTokens)} ${formatCost(turnCost)}${
            turnMs > 0 ? ` ${elapsedLabel(turnMs).trim()}` : ""
          }`
        : "—";
    push(kv(theme, "turn", turnText, undefined, cell));
    const taskMs = taskStart > 0 ? Date.now() - taskStart : lastTaskMs;
    push(
      kv(
        theme,
        "task",
        taskMs > 0 ? elapsedLabel(taskMs).trim() : "—",
        taskStart > 0 ? oc("accent") : undefined,
        cell,
      ),
    );
    push(
      kv(
        theme,
        "cpu",
        state.enabled.cpu ? readCpuLoad() : "off",
        state.enabled.cpu ? undefined : oc("dim"),
        cell,
      ),
    );
    const ram = readRam();
    const ramOn = state.enabled.ram;
    const ramTone =
      !ramOn || ram.percent == null
        ? oc(ramOn ? "muted" : "dim")
        : ram.percent >= 90
          ? oc("red")
          : ram.percent >= 70
            ? oc("yellow")
            : oc("text");
    const ramText =
      !ramOn
        ? "off"
        : ram.percent == null || ram.usedGb == null || ram.totalGb == null
          ? "n/a"
          : `pi ${formatMb(ram.selfMb)} ${ram.usedGb.toFixed(1)}/${ram.totalGb.toFixed(
              1,
            )}g ${Math.round(ram.percent)}%`;
    push(kv(theme, "ram", ramText, ramTone, cell));
    push(kv(theme, "tools", String(pi.getActiveTools().length), undefined, cell));
    push(kv(theme, "think", thinking, thinkingTone, cell));
    rule();

    push(heading(theme, `mcp · ${mcpInfos.length}`, inner - 1));
    if (mcpInfos.length === 0) push(theme.style("none", { fg: oc("muted") }));
    for (const server of mcpInfos.slice(0, 4)) {
      const tone: OcColor =
        server.state === "connected"
          ? "green"
          : server.state === "failed"
            ? "red"
            : server.state === "needs-auth"
              ? "yellow"
              : "muted";
      const note =
        server.detail ?? (server.state === "connected" ? server.exposure : server.state);
      push(
        `${dot(theme, server.state !== "unknown", tone)} ${theme.fg(
          "text",
          server.name,
        )} ${theme.style(note, { fg: oc(tone) })}`,
      );
    }
    if (mcpInfos.length > 4) push(theme.style(`+${mcpInfos.length - 4} more`, { fg: oc("muted") }));
    rule();

    push(heading(theme, "last", inner - 1));
    push(
      theme.style(`you ${truncateToWidth(lastUser || "—", Math.max(1, inner - 5), "…")}`, {
        fg: oc("muted"),
      }),
    );
    push(
      theme.style(`ai  ${truncateToWidth(lastAssistant || "—", Math.max(1, inner - 5), "…")}`, {
        fg: oc("dim"),
      }),
    );

    return lines.map((line) => `${gutter}${line}`);
  }

  /** Live rows for this session, keyed by agent id (module functions above). */
  function liveAgents(now: number = Date.now()): AgentView[] {
    return liveAgentViews(agentViews, now);
  }

  function agentsRender(theme: Theme, width: number): string[] {
    agentEnrichedAt = enrichAgentViews(
      agentViews,
      agentEnrichedAt,
      subagentsManager(),
      Date.now(),
    );
    return agentColumnLines(theme, width, uiTui?.terminal.rows ?? 32, liveAgents());
  }

  function ingestAgent(channel: string, data: unknown): void {
    if (!ingestAgentEvent(agentViews, channel, data)) return;
    // Events are the sync: pull the live record on the same tick instead of
    // waiting for the next detail poll, so ctx% and turns never trail the
    // event that caused them.
    agentEnrichedAt = enrichAgentViews(agentViews, 0, subagentsManager(), Date.now());
    if (!uiTui) return;
    syncProjectPill();
    uiTui.requestRender();
  }

  /** Column is laid out only while there are agents and the chat keeps its room. */
  function agentColumnFits(width: number, height: number): boolean {
    return width >= AGENT_MIN_COLS && height >= 28 && liveAgents().length > 0;
  }

  async function showAgentCard(ctx: ExtensionContext, view: AgentView): Promise<void> {
    if (ctx.mode !== "tui") {
      ctx.ui.notify(
        `${view.type} · ${view.status} · ${formatTokens(view.tokens)} tokens · ${view.turns} turns${
          view.ctxPercent == null ? "" : ` · ${Math.round(view.ctxPercent)}% ctx`
        }${
          view.compactions > 0 ? ` · ${view.compactions} compactions` : ""
        }`,
        "info",
      );
      return;
    }
    await ctx.ui.custom<void>(
      (_tui, theme, _keybindings, done) => {
        let cachedWidth: number | undefined;
        let cachedLines: string[] | undefined;
        return {
          render(width: number) {
            if (cachedLines && cachedWidth === width) return cachedLines;
            cachedWidth = width;
            cachedLines = cardLines(theme, width, agentDetailLines(theme, view));
            return cachedLines;
          },
          handleInput(data: string) {
            if (
              matchesKey(data, Key.escape) ||
              matchesKey(data, Key.enter) ||
              matchesKey(data, Key.space) ||
              matchesKey(data, "q")
            ) {
              done();
            }
          },
          invalidate() {
            cachedWidth = undefined;
            cachedLines = undefined;
          },
        };
      },
      {
        overlay: true,
        overlayOptions: { anchor: "center", width: "64%", maxHeight: "85%" },
        blocked: { kind: "question", message: `agent ${view.type}` },
      },
    );
  }

  /** `/agent` and leader `i g`: pick an agent, then read its full record. */
  async function showAgents(ctx: ExtensionContext): Promise<void> {
    const views = liveAgents();
    if (views.length === 0) {
      ctx.ui.notify("no subagents in this session", "info");
      return;
    }
    if (ctx.mode !== "tui") {
      await showAgentCard(ctx, views[0]);
      return;
    }
    const options = views.map(
      (view) => `${view.type} — ${view.status} · ${view.description || "no description"}`,
    );
    const picked = await selectOverlay(ctx, "agents → detail", options, {
      width: "72%",
      hint: `${G.up || "↑"}${G.down || "↓"} move · ${G.enter || "enter"} open · esc cancel`,
    });
    const index = picked ? options.indexOf(picked) : -1;
    if (index < 0) return;
    await showAgentCard(ctx, views[index]);
  }
  function findOriginal(node: Component): Component {
    const tagged = node as { __piBoardNode?: string; children?: Component[] };
    if (tagged.__piBoardNode === "columns") {
      const children = tagged.children ?? [];
      return (
        children.find((child) => (child as { __piBoardOriginal?: boolean }).__piBoardOriginal) ??
        children.find((child) => !(child as { __piBoardBar?: boolean }).__piBoardBar) ??
        node
      );
    }
    return node;
  }

  function applyFullscreenLayout() {
    if (!uiTui || !isViewportTUI(uiTui) || uiTui.mode !== "fullscreen") return;
    const internals = uiTui as unknown as {
      layoutRoot?: Component;
    };

    if (!layoutOriginal) {
      const current = internals.layoutRoot;
      if (!current) return;
      layoutOriginal = findOriginal(current);
      (layoutOriginal as { __piBoardOriginal?: boolean }).__piBoardOriginal = true;
    }

    if (!layoutRail) {
      layoutRail = {
        render: (width: number) => (lastCtx && uiTheme ? railRender(uiTheme, width, lastCtx) : []),
        invalidate: () => {},
      };
    }
    if (!layoutSidebar) {
      layoutSidebar = {
        render: (width: number) =>
          lastCtx && uiTheme ? sidebarRender(uiTheme, width, lastCtx) : [],
        invalidate: () => {},
      };
    }
    if (!layoutAgents) {
      layoutAgents = {
        render: (width: number) =>
          lastCtx && uiTheme ? agentsRender(uiTheme, width) : [],
        invalidate: () => {},
      };
    }

    if (!layoutColumns) {
      (layoutRail as { __piBoardBar?: boolean }).__piBoardBar = true;
      (layoutSidebar as { __piBoardBar?: boolean }).__piBoardBar = true;
      (layoutAgents as { __piBoardBar?: boolean }).__piBoardBar = true;
      layoutColumns = new HStack(
        [
          {
            component: layoutRail,
            basis: RAIL_WIDTH,
            grow: 0,
            shrink: 0,
            visible: (viewport) => railFits(viewport.width, viewport.height),
          },
          { component: layoutOriginal, basis: 0, grow: 1, shrink: 1, minSize: 1 },
          {
            component: layoutSidebar,
            basis: SIDE_WIDTH,
            grow: 0,
            shrink: 0,
            visible: (viewport) =>
              sideVisible && viewport.width >= SIDE_MIN_COLS && viewport.height >= 28,
          },
          {
            component: layoutAgents,
            basis: AGENT_WIDTH,
            grow: 0,
            shrink: 0,
            visible: (viewport) => agentColumnFits(viewport.width, viewport.height),
          },
        ],
        { align: "stretch" },
      );
      (layoutColumns as { __piBoardNode?: string }).__piBoardNode = "columns";
    }

    layoutRoot = layoutColumns;
    uiTui.setLayoutRoot(layoutRoot);
  }
  type ScrollableViewport = TUI & {
    scrollBy?: (lines: number) => void;
    scrollToTop?: () => void;
    scrollToBottom?: () => void;
  };

  function chatScroll(lines: number) {
    const view = uiTui as ScrollableViewport | undefined;
    view?.scrollBy?.(lines);
    uiTui?.requestRender();
  }

  function chatScrollTop() {
    (uiTui as ScrollableViewport | undefined)?.scrollToTop?.();
    uiTui?.requestRender();
  }

  function chatScrollBottom() {
    (uiTui as ScrollableViewport | undefined)?.scrollToBottom?.();
    uiTui?.requestRender();
  }

  function halfPage(): number {
    return Math.max(1, Math.floor((uiTui?.terminal.rows ?? 24) / 2));
  }

  function pageSize(): number {
    return Math.max(1, (uiTui?.terminal.rows ?? 24) - 4);
  }

  function hideFooter(ctx: ExtensionContext) {
    if (footerHidden) return;
    if (!ctx.hasUI || ctx.mode !== "tui") return;
    ctx.ui.setFooter(() => ({ render: () => [], invalidate: () => {} }));
    footerHidden = true;
  }

  function applyPanels(ctx: ExtensionContext) {
    if (!ctx.hasUI || ctx.mode !== "tui") return;

    ctx.ui.setWidget(
      "pi-board-probe",
      (tui, theme) => {
        uiTui = tui;
        uiTheme = theme;
        return { render: () => [], invalidate: () => {} };
      },
      { placement: "belowEditor" },
    );

    ctx.ui.setWidget("pi-board-menu", undefined);
    ctx.ui.setWidget("pi-board-status", undefined);
    ctx.ui.setWidget("pi-board-chat-status", undefined);

    if (!menuVisible) {
      ctx.ui.setWidget("pi-board-hints", undefined);
    } else {
      ctx.ui.setWidget(
        "pi-board-hints",
        (tui, theme) => {
          uiTui = uiTui ?? tui;
          return {
            render(width: number) {
              const run = lastCtx ? runState(lastCtx) : "idle";
              const busy = run === "thinking" || run === "working";
              const hints: Hint[] = busy
                ? [
                    { key: "esc", label: "stop" },
                    { key: "ctrl+o", label: "expand" },
                    { key: "ctrl+space", label: "cmds" },
                  ]
                : [
                    { key: "space", label: "leader" },
                    // Category keys only steer the rail, so they are hinted only
                    // when the rail column exists.
                    ...(RAIL_ENABLED ? [{ key: "[ ]", label: "category" }] : []),
                    { key: G.enter || "enter", label: "send" },
                    { key: G.next || "tab", label: modeLabel(state.profile) },
                    { key: "ctrl+space", label: "cmds" },
                  ];
              return [hintRow(theme, width, hints)];
            },
            invalidate: () => {},
          };
        },
        { placement: "belowEditor" },
      );
    }

    if (uiTui && isViewportTUI(uiTui) && uiTui.mode === "fullscreen") {
      applyFullscreenLayout();
      uiTui.requestRender();
    }
  }

  async function toggleSidebar(
    ctx: ExtensionContext,
    action: "toggle" | "show" | "hide" = "toggle",
  ) {
    if (!ctx.hasUI || ctx.mode !== "tui") {
      ctx.ui.notify("info panel requires TUI mode", "info");
      return;
    }
    if (action === "show") sideVisible = true;
    else if (action === "hide") sideVisible = false;
    else sideVisible = !sideVisible;
    applyPanels(ctx);
  }

  async function toggleChat(
    ctx: ExtensionContext,
    action: "toggle" | "show" | "hide" = "toggle",
  ) {
    if (!ctx.hasUI || ctx.mode !== "tui") {
      ctx.ui.notify("chat panel requires TUI mode", "info");
      return;
    }
    if (!RAIL_ENABLED) {
      ctx.ui.notify("left panel is off in this build (PI_RAIL=1 brings it back)", "info");
      return;
    }
    if (action === "show") chatVisible = true;
    else if (action === "hide") chatVisible = false;
    else chatVisible = !chatVisible;
    applyPanels(ctx);
  }

  async function toggleMenu(
    ctx: ExtensionContext,
    action: "toggle" | "show" | "hide" = "toggle",
  ) {
    if (!ctx.hasUI || ctx.mode !== "tui") {
      ctx.ui.notify("KEYS section requires TUI mode", "info");
      return;
    }
    if (action === "show") menuVisible = true;
    else if (action === "hide") menuVisible = false;
    else menuVisible = !menuVisible;
    applyPanels(ctx);
  }

  function refresh(ctx: ExtensionContext) {
    lastCtx = ctx;
    if (!ctx.hasUI) return;
    updateSessionStats(ctx);
    hideFooter(ctx);

    if (!uiTui) {
      applyPanels(ctx);
    } else if (isViewportTUI(uiTui) && uiTui.mode === "fullscreen") {
      applyFullscreenLayout();
    }
    syncProjectPill();
    uiTui?.requestRender();
  }

  function record(profile: TrimProfile): void {
    if (recorded === profile) return;
    recorded = profile;
    try {
      pi.appendEntry("pi-board:mode", { profile });
    } catch {
      // Older hosts: the per-session file still carries the mode.
    }
  }

  function apply(ctx: ExtensionContext) {
    applyState(pi, state);
    saveState(state, ctx.sessionManager.getSessionId());
    if (ctx.hasUI) setHostProfile(state.profile);
    record(state.profile);
    refresh(ctx);
  }

  function toggle(id: FeatureId, ctx: ExtensionContext) {
    if (id === "trim") {
      state.profile = state.profile === "off" ? "strict" : "off";
      state.enabled.trim = state.profile !== "off";
    } else {
      state.enabled[id] = !state.enabled[id];
    }
    apply(ctx);
  }

  function cycleProfile(ctx: ExtensionContext) {
    const index = PROFILE_ORDER.indexOf(state.profile);
    state.profile = PROFILE_ORDER[(index + 1) % PROFILE_ORDER.length];
    state.enabled.trim = state.profile !== "off";
    apply(ctx);
    if (ctx.hasUI) {
      ctx.ui.notify(`mode: ${modeLabel(state.profile)} (${state.profile})`, "info");
    }
  }

  function setMode(ctx: ExtensionContext, value: string): boolean {
    const normalized = value.trim().toLowerCase();
    if (!normalized || normalized === "next" || normalized === "cycle") {
      cycleProfile(ctx);
      return true;
    }
    const map: Record<string, TrimProfile> = {
      build: "off",
      off: "off",
      strict: "strict",
      read: "read",
      plan: "plan",
      planning: "plan",
    };
    const profile = map[normalized];
    if (!profile) return false;
    state.profile = profile;
    state.enabled.trim = profile !== "off";
    apply(ctx);
    if (ctx.hasUI) {
      ctx.ui.notify(`mode: ${modeLabel(profile)} (${profile})`, "info");
    }
    return true;
  }

  async function pickMode(ctx: ExtensionContext): Promise<void> {
    if (ctx.mode !== "tui") {
      cycleProfile(ctx);
      return;
    }
    const picked = await ctx.ui.custom<TrimProfile | undefined>(
      (tui, theme, _keybindings, done) => {
        let cursor = PROFILE_ORDER.indexOf(state.profile);
        let cachedWidth: number | undefined;
        let cachedLines: string[] | undefined;
        const invalidate = () => {
          cachedWidth = undefined;
          cachedLines = undefined;
        };
        const render = (width: number): string[] => {
          if (cachedLines && cachedWidth === width) return cachedLines;
          const lines: string[] = [];
          lines.push(accent(theme, `${tag(G.flow, "MODE")} · transition graph`));
          lines.push(flowLine(theme, state.profile));
          lines.push("");
          PROFILE_ORDER.forEach((profile, index) => {
            const selected = index === cursor;
            const marker = cursorMark(theme, selected);
            const name = modeChip(theme, profile, 0, profile === state.profile);
            const gap = " ".repeat(Math.max(0, 10 - visibleWidth(name)));
            const hint = selected
              ? theme.style(MODE_HINT[profile], { fg: CRIMSON, bold: true })
              : theme.fg("muted", MODE_HINT[profile]);
            lines.push(`${marker}${name}${gap} ${hint}`);
          });
          lines.push("");
          lines.push(theme.fg("dim", `${G.up && G.down ? `${G.up}${G.down}` : "j/k"} move · ${G.enter || "enter"} apply · esc cancel`));
          cachedWidth = width;
          cachedLines = cardLines(theme, width, lines);
          return cachedLines;
        };
        return {
          render,
          handleInput(data: string) {
            if (matchesKey(data, Key.escape) || matchesKey(data, "q")) {
              done(undefined);
              return;
            }
            if (matchesKey(data, Key.up) || matchesKey(data, "k")) {
              cursor = (cursor - 1 + PROFILE_ORDER.length) % PROFILE_ORDER.length;
              invalidate();
              tui.requestRender();
              return;
            }
            if (matchesKey(data, Key.down) || matchesKey(data, "j")) {
              cursor = (cursor + 1) % PROFILE_ORDER.length;
              invalidate();
              tui.requestRender();
              return;
            }
            if (matchesKey(data, Key.enter) || matchesKey(data, Key.space)) {
              done(PROFILE_ORDER[cursor]);
            }
          },
          invalidate,
        };
      },
      {
        overlay: true,
        overlayOptions: { anchor: "center", width: "60%", maxHeight: "60%" },
        blocked: { kind: "question", message: "pick a mode" },
      },
    );
    if (!picked) return;
    state.profile = picked;
    state.enabled.trim = picked !== "off";
    apply(ctx);
    if (ctx.hasUI) {
      ctx.ui.notify(`mode: ${modeLabel(picked)} (${picked})`, "info");
    }
  }

  /** Footer actions next to the answer options, opencode style. */
  const ASK_ACTIONS = ["submit", "write", "cancel"] as const;

  async function askQuestion(
    ctx: ExtensionContext,
    question: string,
    options: string[],
  ): Promise<string | undefined> {
    if (options.length === 0) return undefined;
    if (ctx.mode !== "tui") {
      return ctx.hasUI ? ctx.ui.select(question, options) : undefined;
    }
    return ctx.ui.custom<string | undefined>(
      (tui, theme, _keybindings, done) => {
        // One vertical ring: the options first, then submit / write / cancel.
        const rows = options.length + ASK_ACTIONS.length;
        let cursor = 0;
        let chosen = 0;
        let writing = false;
        let draft = "";
        let note = "";
        let cachedWidth: number | undefined;
        let cachedLines: string[] | undefined;
        const invalidate = () => {
          cachedWidth = undefined;
          cachedLines = undefined;
        };
        const repaint = () => {
          invalidate();
          tui.requestRender();
        };
        const actionIndex = (): number => cursor - options.length;
        const moveTo = (next: number) => {
          cursor = (next + rows) % rows;
          if (cursor < options.length) chosen = cursor;
          repaint();
        };
        /** Selected option plus the free-form note, if one was written. */
        const answer = (): string => {
          const pick = options[chosen] ?? options[0] ?? "";
          const extra = note.trim();
          return extra ? `${pick}\n\nuser notes: ${extra}` : pick;
        };
        const runAction = (action: string) => {
          if (action === "write") {
            writing = true;
            draft = note;
            repaint();
            return;
          }
          if (action === "submit") {
            done(answer());
            return;
          }
          done(undefined);
        };
        const render = (width: number): string[] => {
          if (cachedLines && cachedWidth === width) return cachedLines;
          const lines: string[] = [];
          lines.push(accent(theme, tag(G.menu, "QUESTION")));
          lines.push(theme.fg("text", question));
          lines.push("");
          const onActions = !writing && cursor >= options.length;
          options.forEach((option, index) => {
            const selected = !writing && index === cursor;
            const kept = onActions && index === chosen;
            const marker = cursorMark(theme, selected);
            const mark = kept ? `${theme.fg("success", G.check || "*")} ` : "  ";
            const label = selected
              ? theme.style(`${index + 1}. ${option}`, { fg: oc("accent"), bold: true })
              : theme.fg("text", `${index + 1}. ${option}`);
            lines.push(`${marker}${mark}${label}`);
          });
          if (note.trim() && !writing) {
            lines.push(theme.fg("muted", `  ${G.bullet || "-"} note: ${note.trim()}`));
          }
          if (writing) {
            lines.push(
              `${cursorMark(theme, true)}${theme.fg("text", draft)}${theme.style("▏", {
                fg: oc("accent"),
              })}`,
            );
          }
          lines.push("");
          const chips = ASK_ACTIONS.map((action, index) => {
            const focused = !writing && actionIndex() === index;
            return focused
              ? theme.style(` ${action} `, { fg: oc("accent"), bold: true })
              : theme.style(` ${action} `, { fg: oc("muted") });
          });
          lines.push(` ${chips.join(" ")}`);
          lines.push("");
          lines.push(
            theme.fg(
              "dim",
              writing
                ? `${G.enter || "enter"} attach note · esc back`
                : `${G.up && G.down ? `${G.up}${G.down}` : "j/k"} move · ${
                    G.enter || "enter"
                  } run · 1-9 pick · w write · esc cancel`,
            ),
          );
          cachedWidth = width;
          cachedLines = cardLines(theme, width, lines);
          return cachedLines;
        };
        return {
          render,
          handleInput(data: string) {
            if (writing) {
              if (matchesKey(data, Key.escape)) {
                writing = false;
                draft = "";
                repaint();
                return;
              }
              if (matchesKey(data, Key.enter)) {
                // Empty input just goes back to the list, it never submits.
                note = draft;
                draft = "";
                writing = false;
                repaint();
                return;
              }
              if (matchesKey(data, Key.backspace) || matchesKey(data, "ctrl+h")) {
                draft = draft.slice(0, -1);
                repaint();
                return;
              }
              if (data.length === 1 && data >= " ") {
                draft += data;
                repaint();
              }
              return;
            }
            if (matchesKey(data, Key.escape) || data === "q") {
              done(undefined);
              return;
            }
            if (matchesKey(data, Key.up) || data === "k") {
              moveTo(cursor - 1);
              return;
            }
            if (matchesKey(data, Key.down) || data === "j") {
              moveTo(cursor + 1);
              return;
            }
            if (data === "w" || data === "s" || data === "c") {
              runAction(data === "w" ? "write" : data === "s" ? "submit" : "cancel");
              return;
            }
            if (matchesKey(data, Key.enter) || matchesKey(data, Key.space)) {
              if (cursor < options.length) {
                chosen = cursor;
                done(answer());
                return;
              }
              runAction(ASK_ACTIONS[actionIndex()] ?? "cancel");
              return;
            }
            const digit = /^([1-9])$/.exec(data);
            if (digit) {
              const index = Number(digit[1]) - 1;
              if (index < options.length) {
                chosen = index;
                done(answer());
              }
            }
          },
          invalidate,
        };
      },
      {
        overlay: true,
        overlayOptions: { anchor: "center", width: "64%", maxHeight: "60%" },
        blocked: { kind: "question", message: "choose an answer" },
      },
    );
  }

  async function showGraph(ctx: ExtensionContext): Promise<void> {
    if (ctx.mode !== "tui") return;
    await ctx.ui.custom<void>(
      (tui, theme, _keybindings, done) => {
        let cachedWidth: number | undefined;
        let cachedLines: string[] | undefined;
        const invalidate = () => {
          cachedWidth = undefined;
          cachedLines = undefined;
        };
        const render = (width: number): string[] => {
          if (cachedLines && cachedWidth === width) return cachedLines;
          const lines: string[] = [];
          lines.push(accent(theme, `${tag(G.flow, "MODE")} · transition graph`));
          lines.push(theme.fg("dim", "1-4 pick · tab next · esc close"));
          lines.push("");
          lines.push(...graphLines(theme, state.profile));
          lines.push("");
          lines.push(
            `${theme.fg("muted", "allowlist")} ${theme.fg("text", MODE_HINT[state.profile])}`,
          );
          cachedWidth = width;
          cachedLines = cardLines(theme, width, lines);
          return cachedLines;
        };
        return {
          render,
          handleInput(data: string) {
            if (matchesKey(data, Key.escape) || matchesKey(data, "q")) {
              done();
              return;
            }
            if (data === "\t") {
              cycleProfile(ctx);
              invalidate();
              tui.requestRender();
              return;
            }
            const digit = /^([1-4])$/.exec(data);
            if (digit) {
              const profile = PROFILE_ORDER[Number(digit[1]) - 1];
              state.profile = profile;
              state.enabled.trim = profile !== "off";
              apply(ctx);
              invalidate();
              tui.requestRender();
            }
          },
          invalidate,
        };
      },
      {
        overlay: true,
        overlayOptions: { anchor: "center", width: "56%", maxHeight: "70%" },
        blocked: { kind: "question", message: "mode graph" },
      },
    );
  }

  function summary(ctx: ExtensionContext): string {
    const enabled = FEATURES.filter((feature) => featureEnabled(state, feature.id))
      .map((feature) => feature.id)
      .join(", ");
    return [
      `scope: ${scopeLabel(ctx)}`,
      `enabled: ${enabled || "none"}`,
      `mode: ${modeLabel(state.profile)} (${state.profile})`,
      `cpu: ${readCpuLoad()}`,
      `mcp: ${mcpServerCount(pi, ctx.cwd)}`,
      "docs: docs/board.puml",
    ].join(" · ");
  }

  function centerLine(value: string, width: number): string {
    if (!value.trim()) return "";
    const clipped = truncateToWidth(value, Math.max(1, width), "…");
    const pad = Math.max(0, Math.floor((width - visibleWidth(clipped)) / 2));
    return " ".repeat(pad) + clipped;
  }

  /** Centered startup card above the chat: session, context, mode flow, model, project, keys. */
  function headerLines(theme: Theme, width: number, ctx: ExtensionContext): string[] {
    const model =
      (ctx.model as { name?: string } | undefined)?.name ??
      (ctx.model as { id?: string } | undefined)?.id ??
      "model?";
    const rule = theme.style("─".repeat(Math.max(8, Math.min(46, width - 8))), {
      fg: oc("border"),
    });
    const item = (glyph: string, label: string, value: string): string =>
      `${theme.style(glyph, { fg: oc("accent") })} ${theme.style(label.padEnd(7), {
        fg: oc("muted"),
      })} ${value}`;

    const usage = ctx.getContextUsage?.();
    const pct = ctxShare(usage);
    const used =
      usage?.tokens == null
        ? "n/a"
        : `${formatTokens(usage.tokens)}/${formatTokens(compactAt(usage.contextWindow))}`;
    const ctxColor = ctxTone(usage);
    const meter = ctxMeter(usage, 8);
    const tools = pi.getActiveTools().length;
    const contextValue = [
      `${theme.style(used, { fg: ctxColor })}${
        pct == null ? "" : ` ${theme.style(`${Math.round(pct)}%`, { fg: ctxColor })}`
      }${meter ? ` ${theme.style(meter, { fg: ctxColor })}` : ""}`,
      theme.fg(
        "muted",
        `rules ${resourceCounts.rules} · skills ${resourceCounts.skills} · prompts ${resourceCounts.prompts} · tools ${tools}`,
      ),
    ].join(" ");
    const session = sessionName.trim();
    const sessionValue = session
      ? `${theme.fg("text", session)} ${theme.fg("muted", `${messageCount} msgs`)}`
      : theme.fg("muted", `untitled ${G.dot || "·"} ${messageCount} msgs`);

    const lines = [
      "",
      accent(theme, `${G.cog || "*"} qFioofa pi ${G.cog || "*"}`),
      item(G.msgs || "▸", "session", sessionValue),
      rule,
      theme.fg("dim", "mode · tab to cycle"),
      flowLine(theme, state.profile),
      "",
      item(G.context || "*", "context", contextValue),
      item(G.model || "@", "model", theme.fg("text", model)),
      item(
        G.project || "~",
        "project",
        `${theme.fg("text", basename(ctx.cwd) || "~")} ${theme.fg("muted", branchName)}`,
      ),
      item(
        G.branch || ">",
        "scope",
        `${theme.fg("text", scopeLabel(ctx))} ${theme.fg("muted", `mcp ${mcpServerCount(pi, ctx.cwd)}`)}`,
      ),
      item(
        G.quick || "*",
        "keys",
        theme.fg(
          "muted",
          RAIL_ENABLED ? "space leader · [ ] category · ctrl+space cmds" : "space leader · ctrl+space cmds",
        ),
      ),
    ];
    return lines.map((line) => centerLine(line, width));
  }

  interface PaletteItem {
    label: string;
    group: string;
    hint?: string;
    run: (ctx: ExtensionContext) => void | Promise<void>;
  }

  function paletteItems(): PaletteItem[] {
    const tools: PaletteItem[] = FEATURES.map((feature) => {
      const on = feature.id === "trim" ? state.profile !== "off" : featureEnabled(state, feature.id);
      return {
        label: feature.label,
        group: "tools",
        hint: `${on ? "on" : "off"} ${G.dot || "·"} ${feature.bind ?? `panel:${feature.group}`}`,
        run: (ctx: ExtensionContext) => toggle(feature.id, ctx),
      };
    });
    const insert = (label: string, group: string, text: string): PaletteItem => ({
      label,
      group,
      hint: text.trim(),
      run: (ctx: ExtensionContext) => ctx.ui.setEditorText(text),
    });
    return [
      ...tools,
      {
        label: `mode: ${modeLabel(state.profile)}`,
        group: "session",
        hint: "pick",
        run: (ctx: ExtensionContext) => pickMode(ctx),
      },
      {
        label: "mode graph",
        group: "session",
        hint: "/graph",
        run: (ctx: ExtensionContext) => showGraph(ctx),
      },
      {
        label: "info panel",
        group: "view",
        hint: "/sidebar",
        run: (ctx: ExtensionContext) => toggleSidebar(ctx),
      },
      {
        label: "rail",
        group: "view",
        hint: "/chatbar",
        run: (ctx: ExtensionContext) => toggleChat(ctx),
      },
      {
        label: "hint row",
        group: "view",
        hint: "/menu",
        run: (ctx: ExtensionContext) => toggleMenu(ctx),
      },
      {
        label: "categories",
        group: "view",
        hint: "/categories",
        run: (ctx: ExtensionContext) => openCategoryAtCursor(ctx),
      },
      insert("resume session", "session", "/resume"),
      insert("session tree", "session", "/tree"),
      insert("fork session", "session", "/fork"),
      insert("context usage", "session", "/context"),
      insert("usage report", "session", "/usage"),
      insert("mcp servers", "tools", "/mcp"),
      insert("ask a question", "session", "/ask "),
      insert("orchestrate (multi-agent)", "session", "/orchestrate "),
      insert("parallel agents", "session", "/parallel"),
      insert("workflows navigator", "session", "/workflows "),
      insert("lazygit (floating window)", "tools", "/lazygit"),
      insert("nvim (floating window)", "tools", "/nvim "),
    ];
  }

  async function showPalette(ctx: ExtensionContext): Promise<void> {
    if (ctx.mode !== "tui") {
      ctx.ui.notify(summary(ctx), "info");
      return;
    }

    const items = paletteItems();
    const picked = await ctx.ui.custom<PaletteItem | undefined>(
      (tui, theme, _keybindings, done) => {
        let query = "";
        let cursor = 0;
        let visible: PaletteItem[] = items;
        let cachedWidth: number | undefined;
        let cachedLines: string[] | undefined;

        const invalidate = () => {
          cachedWidth = undefined;
          cachedLines = undefined;
        };

        const refilter = () => {
          const q = query.trim().toLowerCase();
          visible =
            q === ""
              ? items
              : items.filter((item) =>
                  `${item.group} ${item.label} ${item.hint ?? ""}`.toLowerCase().includes(q),
                );
          cursor = Math.min(cursor, Math.max(0, visible.length - 1));
          invalidate();
        };

        const render = (width: number): string[] => {
          if (cachedLines && cachedWidth === width) return cachedLines;

          const lines: string[] = [];
          lines.push(theme.style("commands", { fg: oc("accent"), bold: true }));
          lines.push(
            `${theme.style("›", { fg: oc("accent") })} ${theme.fg("text", query)}${theme.style(
              "▏",
              { fg: oc("accent") },
            )}`,
          );
          lines.push("");

          let lastGroup = "";
          visible.slice(0, 12).forEach((item, index) => {
            if (item.group !== lastGroup) {
              lastGroup = item.group;
              lines.push(heading(theme, item.group, Math.max(8, width - 6)));
            }
            const selected = index === cursor;
            const bar = selected ? theme.style("▏", { fg: oc("accent"), bold: true }) : " ";
            const label = selected
              ? theme.style(item.label, { fg: oc("accent"), bold: true })
              : theme.fg("text", item.label);
            const hint = theme.style(item.hint ?? "", { fg: oc("muted") });
            lines.push(`${bar} ${label}  ${hint}`);
          });
          if (visible.length === 0) lines.push(theme.style("no match", { fg: oc("muted") }));

          lines.push("");
          lines.push(
            theme.style(
              `${G.up && G.down ? `${G.up}${G.down}` : "j/k"} move · ${
                G.enter || "enter"
              } run · esc close`,
              { fg: oc("dim") },
            ),
          );

          cachedWidth = width;
          cachedLines = cardLines(theme, width, lines);
          return cachedLines;
        };

        return {
          render,
          handleInput(data: string) {
            const count = Math.max(1, visible.length);
            if (matchesKey(data, Key.escape)) {
              done(undefined);
              return;
            }
            if (
              matchesKey(data, Key.up) ||
              matchesKey(data, "ctrl+p") ||
              matchesKey(data, "ctrl+k")
            ) {
              cursor = (cursor - 1 + count) % count;
              invalidate();
              tui.requestRender();
              return;
            }
            if (
              matchesKey(data, Key.down) ||
              matchesKey(data, "ctrl+n") ||
              matchesKey(data, "ctrl+j")
            ) {
              cursor = (cursor + 1) % count;
              invalidate();
              tui.requestRender();
              return;
            }
            if (matchesKey(data, Key.enter)) {
              const item = visible[cursor];
              if (item) done(item);
              return;
            }
            if (matchesKey(data, Key.backspace) || matchesKey(data, "ctrl+h")) {
              query = query.slice(0, -1);
              refilter();
              tui.requestRender();
              return;
            }
            if (data.length === 1 && data >= " ") {
              query += data;
              cursor = 0;
              refilter();
              tui.requestRender();
            }
          },
          invalidate,
        };
      },
      {
        overlay: true,
        overlayOptions: { anchor: "center", width: "60%", maxHeight: "70%" },
        blocked: { kind: "question", message: "pick a command" },
      },
    );

    if (picked) await picked.run(ctx);
  }

  const featureOn = (feature: FeatureDef): boolean =>
    feature.id === "trim" ? state.profile !== "off" : featureEnabled(state, feature.id);

  /** Category window: the left-panel groups become toggleable feature lists. */
  async function showCategory(ctx: ExtensionContext, group: string): Promise<void> {
    const features = FEATURES.filter((feature) => feature.group === group);
    if (features.length === 0) return;
    const label = GROUP_LABELS[group] ?? features[0]?.groupLabel ?? group;

    if (ctx.mode !== "tui") {
      ctx.ui.notify(
        `${label}: ${features
          .map((feature) => `${feature.label}=${featureOn(feature) ? "on" : "off"}`)
          .join(" · ")}`,
        "info",
      );
      return;
    }

    await ctx.ui.custom<void>(
      (tui, theme, _keybindings, done) => {
        let cursor = 0;
        let cachedWidth: number | undefined;
        let cachedLines: string[] | undefined;
        const invalidate = () => {
          cachedWidth = undefined;
          cachedLines = undefined;
        };
        const render = (width: number): string[] => {
          if (cachedLines && cachedWidth === width) return cachedLines;
          const lines: string[] = [];
          lines.push(
            accent(theme, `${tag(G.categories || G.menu, "CATEGORY")} · ${label.toLowerCase()}`),
          );
          lines.push(
            theme.fg(
              "dim",
              `${G.up && G.down ? `${G.up}${G.down}` : "j/k"} move · ${
                G.enter || "enter"
              } toggle · [ ] category · esc close`,
            ),
          );
          lines.push("");
          features.forEach((feature, index) => {
            const selected = index === cursor;
            const marker = cursorMark(theme, selected);
            const on = featureOn(feature);
            const mark = theme.fg(on ? "success" : "dim", on ? G.on || "●" : G.off || "○");
            const name = selected
              ? theme.style(feature.label, { fg: oc("accent"), bold: true })
              : theme.fg("text", feature.label);
            lines.push(`${marker}${mark} ${name}  ${theme.fg("muted", feature.hint)}`);
          });
          lines.push("");
          lines.push(
            theme.fg("dim", `${features.filter(featureOn).length}/${features.length} on`),
          );
          cachedWidth = width;
          cachedLines = cardLines(theme, width, lines);
          return cachedLines;
        };
        return {
          render,
          handleInput(data: string) {
            if (matchesKey(data, Key.escape) || data === "q") {
              done();
              return;
            }
            if (matchesKey(data, Key.up) || data === "k") {
              cursor = (cursor - 1 + features.length) % features.length;
              invalidate();
              tui.requestRender();
              return;
            }
            if (matchesKey(data, Key.down) || data === "j") {
              cursor = (cursor + 1) % features.length;
              invalidate();
              tui.requestRender();
              return;
            }
            if (matchesKey(data, Key.enter) || matchesKey(data, Key.space)) {
              const feature = features[cursor];
              if (feature) toggle(feature.id, ctx);
              invalidate();
              tui.requestRender();
            }
          },
          invalidate,
        };
      },
      {
        overlay: true,
        overlayOptions: { anchor: "center", width: "64%", maxHeight: "70%" },
        blocked: { kind: "question", message: "toggle features" },
      },
    );
  }

  async function openCategoryAtCursor(ctx: ExtensionContext): Promise<void> {
    const nav = navRows();
    categoryCursor = Math.min(Math.max(categoryCursor, 0), nav.length - 1);
    const row = nav[categoryCursor];
    if (!row) return;
    if (row.group === "session") await showPalette(ctx);
    else await showCategory(ctx, row.group);
  }

  type Tier = "small" | "medium" | "big";
  const TIERS: Tier[] = ["small", "medium", "big"];

  interface ParallelPlan {
    tasks: string[];
    tier: Tier;
  }

  function parallelPrompt(plan: ParallelPlan): string {
    const list = plan.tasks.map((task, index) => `${index + 1}. ${task}`).join("\n");
    return [
      "Run a dynamic workflow in the background with the workflow tool.",
      `Fan out these ${plan.tasks.length} independent tasks across parallel subagents and synthesize the results into one answer:`,
      list,
      `Use tier "${plan.tier}" for every agent and keep the same cwd.`,
      "Do not ask follow-up questions; start the run and report the run id.",
    ].join("\n");
  }

  /** Composer for parallel agents: add tasks, pick a tier, run. */
  async function composeParallel(ctx: ExtensionContext): Promise<ParallelPlan | undefined> {
    if (ctx.mode !== "tui") {
      const prompt = parallelPrompt({ tasks: ["<task>"], tier: "medium" });
      ctx.ui.setEditorText(prompt);
      return undefined;
    }

    return ctx.ui.custom<ParallelPlan | undefined>(
      (tui, theme, _keybindings, done) => {
        const tasks: string[] = [];
        let cursor = 0;
        let editIndex = -1;
        let editing = false;
        let draft = "";
        let tier: Tier = "medium";
        let notice = "";
        let cachedWidth: number | undefined;
        let cachedLines: string[] | undefined;
        const invalidate = () => {
          cachedWidth = undefined;
          cachedLines = undefined;
        };
        const clamp = () => {
          cursor = Math.min(Math.max(cursor, 0), Math.max(0, tasks.length - 1));
        };
        const commit = () => {
          const value = draft.trim();
          if (value) {
            if (editIndex >= 0 && editIndex < tasks.length) tasks[editIndex] = value;
            else {
              tasks.push(value);
              cursor = tasks.length - 1;
            }
            notice = "";
          }
          editing = false;
          draft = "";
          editIndex = -1;
          invalidate();
        };

        const render = (width: number): string[] => {
          if (cachedLines && cachedWidth === width) return cachedLines;
          const lines: string[] = [];
          lines.push(
            accent(
              theme,
              `${tag(G.categories || G.menu, "PARALLEL")} · ${tasks.length} task${
                tasks.length === 1 ? "" : "s"
              } · tier ${tier}`,
            ),
          );
          lines.push(
            theme.fg(
              "dim",
              "a add · e edit · d delete · t tier · r run · esc close",
            ),
          );
          lines.push("");
          if (tasks.length === 0 && !editing) {
            lines.push(theme.fg("muted", "no tasks yet — press a, then type"));
          }
          tasks.forEach((task, index) => {
            const selected = index === cursor && !editing;
            const marker = cursorMark(theme, selected);
            const num = theme.fg("dim", String(index + 1).padStart(2, " "));
            const label = selected
              ? theme.style(task, { fg: oc("accent"), bold: true })
              : theme.fg("text", task);
            lines.push(`${marker}${num} ${label}`);
          });
          if (editing) {
            lines.push(
              `${cursorMark(theme, true)}${theme.fg("text", draft)}${theme.style("▏", {
                fg: oc("accent"),
              })}`,
            );
          }
          if (notice) lines.push(theme.style(notice, { fg: oc("yellow") }));
          lines.push("");
          lines.push(
            theme.fg(
              "dim",
              "r launches /workflows in the background · progress: /workflows",
            ),
          );
          cachedWidth = width;
          cachedLines = cardLines(theme, width, lines);
          return cachedLines;
        };

        return {
          render,
          handleInput(data: string) {
            if (editing) {
              if (matchesKey(data, Key.escape)) {
                editing = false;
                draft = "";
                editIndex = -1;
                invalidate();
                tui.requestRender();
                return;
              }
              if (matchesKey(data, Key.enter)) {
                commit();
                tui.requestRender();
                return;
              }
              if (matchesKey(data, Key.backspace) || matchesKey(data, "ctrl+h")) {
                draft = draft.slice(0, -1);
                invalidate();
                tui.requestRender();
                return;
              }
              if (data.length === 1 && data >= " ") {
                draft += data;
                invalidate();
                tui.requestRender();
              }
              return;
            }

            if (matchesKey(data, Key.escape) || data === "q") {
              done(undefined);
              return;
            }
            if (matchesKey(data, Key.up) || data === "k") {
              cursor = cursor - 1;
              clamp();
              invalidate();
              tui.requestRender();
              return;
            }
            if (matchesKey(data, Key.down) || data === "j") {
              cursor = cursor + 1;
              clamp();
              invalidate();
              tui.requestRender();
              return;
            }
            if (data === "a") {
              editing = true;
              draft = "";
              editIndex = -1;
              invalidate();
              tui.requestRender();
              return;
            }
            if (data === "e") {
              const task = tasks[cursor];
              if (task) {
                editing = true;
                draft = task;
                editIndex = cursor;
                invalidate();
                tui.requestRender();
              }
              return;
            }
            if (data === "d") {
              tasks.splice(cursor, 1);
              clamp();
              invalidate();
              tui.requestRender();
              return;
            }
            if (data === "t") {
              tier = TIERS[(TIERS.indexOf(tier) + 1) % TIERS.length];
              invalidate();
              tui.requestRender();
              return;
            }
            if (data === "r" || matchesKey(data, Key.enter)) {
              const ready = tasks.map((task) => task.trim()).filter(Boolean);
              if (ready.length < 2) {
                notice = "need at least 2 tasks";
                invalidate();
                tui.requestRender();
                return;
              }
              done({ tasks: ready, tier });
            }
          },
          invalidate,
        };
      },
      {
        overlay: true,
        overlayOptions: { anchor: "center", width: "64%", maxHeight: "70%" },
        blocked: { kind: "question", message: "compose parallel agents" },
      },
    );
  }

  async function launchParallel(ctx: ExtensionContext): Promise<void> {
    const plan = await composeParallel(ctx);
    if (!plan) return;
    const prompt = parallelPrompt(plan);
    const hasWorkflows = pi
      .getCommands()
      .some((command) => (command as { name?: string }).name === "workflows");
    const send = pi.sendUserMessage.bind(pi) as (
      content: string,
      options?: { expandPromptTemplates?: boolean },
    ) => Promise<void>;
    try {
      if (hasWorkflows) {
        await send(`/workflows run ${prompt}`, { expandPromptTemplates: true });
        ctx.ui.notify(`parallel: ${plan.tasks.length} agents started (${plan.tier})`, "info");
      } else {
        await send(prompt);
        ctx.ui.notify("parallel: workflow package not found; sent the plan to the agent", "info");
      }
    } catch {
      ctx.ui.setEditorText(prompt);
      ctx.ui.notify("parallel: could not start the turn; prompt is in the editor", "info");
    }
  }

  pi.events.on("pi-board:refresh", () => {
    state = loadState();
    state.profile = resolveSessionProfile(lastCtx);
    state.enabled.trim = state.profile !== "off";
    recorded = state.profile;
    if (lastCtx?.hasUI) setHostProfile(state.profile);
    if (lastCtx) refresh(lastCtx);
  });

  pi.registerCommand("quick", {
    description: "Command palette: search and run any board command or toggle",
    handler: async (_args, ctx) => showPalette(ctx),
  });

  pi.registerCommand("board", {
    description: "Show the pi-board summary",
    handler: async (_args, ctx) => {
      if (ctx.mode === "tui") {
        await showPalette(ctx);
      } else {
        ctx.ui.notify(summary(ctx), "info");
      }
    },
  });

  pi.registerCommand("trim-status", {
    description: "Show the current mode and active tools",
    handler: async (_args, ctx) => {
      ctx.ui.notify(`mode: ${modeLabel(state.profile)} (${state.profile}) · tools: ${pi.getActiveTools().length}`, "info");
    },
  });

  pi.registerCommand("mode", {
    description: "Switch mode: build | plan | read | strict | next (no arg opens the picker)",
    handler: async (args, ctx) => {
      const value = args.trim().toLowerCase();
      if (!value || value === "pick" || value === "select") {
        await pickMode(ctx);
        return;
      }
      if (!setMode(ctx, value)) {
        ctx.ui.notify("usage: /mode [build|plan|read|strict|next]", "info");
      }
    },
  });

  pi.registerCommand("graph", {
    description: "Show the mode transition graph",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify(
          `mode: ${modeLabel(state.profile)} · ${PROFILE_ORDER.map((profile) => modeLabel(profile)).join(` ${G.arrow || "->"} `)} ${G.arrow || "->"} ${modeLabel("off")}`,
          "info",
        );
        return;
      }
      await showGraph(ctx);
    },
  });

  pi.registerCommand("ask", {
    description: "Interactive multiple-choice question: /ask Question? | Option A | Option B",
    handler: async (args, ctx) => {
      const parts = args.split("|").map((part) => part.trim()).filter(Boolean);
      const question = parts[0] ?? "";
      const options = parts.slice(1);
      if (!question || options.length === 0) {
        ctx.ui.notify("usage: /ask Question? | Option A | Option B", "info");
        return;
      }
      const picked = await askQuestion(ctx, question, options);
      if (!picked) {
        ctx.ui.notify("question cancelled", "info");
        return;
      }
      ctx.ui.setEditorText(picked);
      ctx.ui.notify(`answer: ${picked}`, "info");
    },
  });

  pi.registerShortcut("ctrl+space", {
    description: "Open quick access panel",
    handler: async (ctx) => showPalette(ctx),
  });

  // nVim leader: Space on an empty editor (primary) or `<C-;>` (fallback).
  bindLeader(pi, "ctrl+;", "space");

  pi.registerCommand("parallel", {
    description: "Interactive composer for parallel subagents (add tasks, tier, run)",
    handler: async (_args, ctx) => launchParallel(ctx),
  });

  pi.registerCommand("categories", {
    description:
      "Switch the left-panel category: [session|f|i|w|c|d|p|t|u] (no arg opens the selected one)",
    handler: async (args, ctx) => {
      const value = args.trim().toLowerCase();
      const nav = navRows();
      if (!value) {
        await openCategoryAtCursor(ctx);
        return;
      }
      const index = nav.findIndex(
        (row) => row.group === value || row.label.toLowerCase() === value,
      );
      if (index < 0) {
        ctx.ui.notify(`usage: /categories [${nav.map((row) => row.group).join("|")}]`, "info");
        return;
      }
      categoryCursor = index;
      const row = nav[index];
      if (row.group === "session") await showPalette(ctx);
      else await showCategory(ctx, row.group);
    },
  });

  pi.registerCommand("sidebar", {
    description: "Toggle the right info panel: show | hide | toggle",
    handler: async (args, ctx) => {
      const action = args.trim() as "show" | "hide" | "toggle" | "";
      if (action && !["show", "hide", "toggle"].includes(action)) {
        ctx.ui.notify("usage: /sidebar [show|hide|toggle]", "info");
        return;
      }
      await toggleSidebar(ctx, action || "toggle");
    },
  });

  pi.registerCommand("agent", {
    description:
      "Subagents: live status, turns, tokens, ctx%, compactions — pick one for its full record",
    handler: async (_args, ctx) => showAgents(ctx),
  });

  pi.registerShortcut("alt+shift+g", {
    description: "Show the mode transition graph",
    handler: async (ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify(
          `mode: ${modeLabel(state.profile)} · ${PROFILE_ORDER.map((profile) => modeLabel(profile)).join(` ${G.arrow || "->"} `)} ${G.arrow || "->"} ${modeLabel("off")}`,
          "info",
        );
        return;
      }
      await showGraph(ctx);
    },
  });

  pi.registerShortcut("alt+shift+s", {
    description: "Toggle the right info panel",
    handler: async (ctx) => toggleSidebar(ctx),
  });

  pi.registerCommand("chatbar", {
    description: "Toggle the left last-chat panel: show | hide | toggle",
    handler: async (args, ctx) => {
      const action = args.trim() as "show" | "hide" | "toggle" | "";
      if (action && !["show", "hide", "toggle"].includes(action)) {
        ctx.ui.notify("usage: /chatbar [show|hide|toggle]", "info");
        return;
      }
      await toggleChat(ctx, action || "toggle");
    },
  });

  pi.registerShortcut("alt+shift+c", {
    description: "Toggle the left last-chat panel",
    handler: async (ctx) => toggleChat(ctx),
  });

  pi.registerCommand("menu", {
    description: "Toggle the KEYS section in the left panel: show | hide | toggle",
    handler: async (args, ctx) => {
      const action = args.trim() as "show" | "hide" | "toggle" | "";
      if (action && !["show", "hide", "toggle"].includes(action)) {
        ctx.ui.notify("usage: /menu [show|hide|toggle]", "info");
        return;
      }
      await toggleMenu(ctx, action || "toggle");
    },
  });

  pi.registerShortcut("ctrl+alt+m", {
    description: "Toggle the KEYS section in the left panel",
    handler: async (ctx) => toggleMenu(ctx),
  });

  for (const feature of FEATURES) {
    if (!feature.bind) continue;
    pi.registerShortcut(feature.bind as KeyId, {
      description: `Toggle ${feature.label}`,
      handler: async (ctx) => {
        toggle(feature.id, ctx);
        if (ctx.hasUI) {
          ctx.ui.notify(`${feature.label}: ${featureEnabled(state, feature.id) ? "on" : "off"}`, "info");
        }
      },
    });
  }

  // nVim-style `<leader>xy` (leader = space, fallback ctrl+;), see ~/qf/nvim/BINDS.md.
  registerLeader({ keys: "f c", label: "command palette", run: (ctx) => showPalette(ctx) });
  registerLeader({
    keys: "f h",
    label: "board summary (help)",
    run: (ctx) => ctx.ui.notify(summary(ctx), "info"),
  });
  registerLeader({ keys: "f k", label: "toggle KEYS panel (keymaps)", run: (ctx) => toggleMenu(ctx) });
  registerLeader({ keys: "g m", label: "mode transition graph", run: (ctx) => showGraph(ctx) });
  registerLeader({
    keys: "i a",
    label: "ask: /ask question | option | option",
    run: (ctx) => ctx.ui.setEditorText("/ask "),
  });
  registerLeader({ keys: "i q", label: "command palette: tools group", run: (ctx) => showPalette(ctx) });
  registerLeader({
    keys: "i o",
    label: "orchestrate: /orchestrate goal",
    run: (ctx) => ctx.ui.setEditorText("/orchestrate "),
  });
  registerLeader({
    keys: "i p",
    label: "parallel agents composer",
    run: (ctx) => launchParallel(ctx),
  });
  registerLeader({
    keys: "i g",
    label: "subagents: status and details",
    run: (ctx) => showAgents(ctx),
  });
  registerLeader({
    keys: "i w",
    label: "workflow navigator: /workflows",
    run: (ctx) => ctx.ui.setEditorText("/workflows "),
  });
  registerLeader({ keys: "m m", label: "mode picker", run: (ctx) => pickMode(ctx) });
  registerLeader({
    keys: "m s",
    label: "mode status",
    run: (ctx) =>
      ctx.ui.notify(
        `mode: ${modeLabel(state.profile)} (${state.profile}) · tools: ${pi.getActiveTools().length}`,
        "info",
      ),
  });
  registerLeader({ keys: "u s", label: "toggle info panel", run: (ctx) => toggleSidebar(ctx) });
  registerLeader({ keys: "u c", label: "toggle chat panel", run: (ctx) => toggleChat(ctx) });
  registerLeader({ keys: "u k", label: "toggle KEYS panel", run: (ctx) => toggleMenu(ctx) });
  registerLeader({
    keys: "u l",
    label: "left-panel categories",
    run: (ctx) => openCategoryAtCursor(ctx),
  });

  pi.registerTool({
    name: "board_ask",
    label: "Ask user",
    description: "Ask the user an interactive multiple-choice question in the TUI and return the choice",
    promptSnippet: "Ask a structured question when a decision changes the implementation",
    promptGuidelines: [
      "Use board_ask only when the answer is material and cannot be inferred from the repository.",
      "Prefer two to four options and put the recommended one first.",
    ],
    parameters: ASK_SCHEMA,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (!state.enabled.questions) {
        return {
          content: [{ type: "text", text: "Questions are disabled. Enable them in /quick." }],
          details: {},
          isError: true,
        };
      }
      const question = String(params.question ?? "").trim();
      const options = params.options.map((option) => String(option));
      if (!question || options.length < 2) {
        return {
          content: [{ type: "text", text: "board_ask needs a question and at least two options." }],
          details: {},
          isError: true,
        };
      }
      const picked = await askQuestion(ctx, question, options);
      if (!picked) {
        return {
          content: [{ type: "text", text: "User cancelled the question." }],
          details: {},
          isError: true,
        };
      }
      return {
        content: [{ type: "text", text: picked }],
        details: { question, answer: picked },
      };
    },
  });

  pi.registerTool({
    name: "plantuml",
    label: "PlantUML",
    description: "Render PlantUML source to SVG or PNG using the local plantuml binary",
    promptSnippet: "Render a PlantUML diagram from a .puml source string",
    promptGuidelines: [
      "Use plantuml when the user asks for a diagram; use tables for comparisons.",
      "Keep the source focused: one diagram per call.",
    ],
    parameters: PLANTUML_SCHEMA,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      if (!state.enabled.plantuml) {
        return {
          content: [{ type: "text", text: "PlantUML is disabled. Enable it in /quick." }],
          details: {},
          isError: true,
        };
      }

      const source = String(params.source ?? "");
      if (!source.trim()) {
        return {
          content: [{ type: "text", text: "PlantUML source is empty." }],
          details: {},
          isError: true,
        };
      }

      const format = params.format === "png" ? "png" : "svg";
      const name = safeName(params.name);
      // Outside build the diagram is a write like any other: it lands in the
      // sandbox, so /mode plan can still draw without dirtying docs/rendered.
      const outDir = isSandboxed(state.profile)
        ? join(SANDBOX_ROOT, "docs", "rendered")
        : join(ctx.cwd, "docs", "rendered");
      const tempDir = mkdtempSync(join(tmpdir(), "pi-board-"));
      const input = join(tempDir, `${name}.puml`);

      try {
        mkdirSync(outDir, { recursive: true });
        writeFileSync(input, source, "utf8");

        const check = await pi.exec("plantuml", ["-checkonly", input], { signal, timeout: 15_000 });
        if (check.code !== 0) {
          return {
            content: [
              {
                type: "text",
                text: `PlantUML check failed (${check.code}):\n${check.stderr || check.stdout}`,
              },
            ],
            details: {},
            isError: true,
          };
        }

        const render = await pi.exec("plantuml", [`-t${format}`, "-o", outDir, input], {
          signal,
          timeout: 30_000,
        });
        if (render.code !== 0) {
          return {
            content: [
              {
                type: "text",
                text: `PlantUML render failed (${render.code}):\n${render.stderr || render.stdout}`,
              },
            ],
            details: {},
            isError: true,
          };
        }

        const output = join(outDir, `${name}.${format}`);
        return {
          content: [{ type: "text", text: `Rendered ${output}` }],
          details: { path: output, format },
        };
      } finally {
        try {
          rmSync(tempDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup failures
        }
      }
    },
  });

  // `@tintinweb/pi-subagents` publishes every agent — top-level, nested and
  // workflow children — on the in-process event bus. Uninstalled or filtered
  // out, nothing ever arrives and the right-hand column never appears.
  for (const channel of [
    "subagents:created",
    "subagents:started",
    "subagents:steered",
    "subagents:completed",
    "subagents:failed",
    "subagents:compacted",
    "subagents:usage",
  ]) {
    agentUnsubscribes.push(pi.events.on(channel, (data) => ingestAgent(channel, data)));
  }

  pi.on("session_start", async (_event, ctx) => {
    state = loadState();
    state.profile = resolveSessionProfile(ctx);
    state.enabled.trim = state.profile !== "off";
    recorded = state.profile;
    if (ctx.hasUI) setHostProfile(state.profile);
    usageSeen = 0;
    sessionCost = 0;
    lastUser = "";
    lastAssistant = "";
    messageCount = 0;
    resourceCounts = { rules: 0, skills: 0, prompts: 0 };
    contextProbed = false;
    sessionName = "";
    categoryCursor = 0;
    agentViews.clear();
    agentEnrichedAt = 0;
    turnStart = 0;
    mcpAlarms = 0;
    branchDirty = false;
    sessionRevealUntil = 0;
    revealSession();
    if (state.baseTools.length === 0) {
      state.baseTools = pi.getActiveTools();
    }
    saveState(state, ctx.sessionManager.getSessionId());
    applyState(pi, state);
    inputUnsubscribe?.();
    inputUnsubscribe = undefined;
    runTransient = undefined;
    agentActive = false;
    toolActive = 0;
    thinkingActive = false;
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = undefined;
    }
    if (mcpTimer) {
      clearInterval(mcpTimer);
      mcpTimer = undefined;
    }
    if (gitTimer) {
      clearInterval(gitTimer);
      gitTimer = undefined;
    }
    footerHidden = false;
    hideFooter(ctx);
    if (ctx.hasUI && ctx.mode === "tui") {
      try {
        ctx.ui.setEditorComponent(
          (tui, editorTheme, keybindings) => {
            boardEditor = new BoardEditor(
              tui,
              editorTheme,
              keybindings,
              () => modeLabel(state.profile),
              () => state.profile,
              () => uiTheme,
              () => cycleProfile(ctx),
            );
            return boardEditor;
          },
        );
      } catch {
        // older host without setEditorComponent: keep the built-in editor
      }
      try {
        ctx.ui.setHeader((_tui, theme) => ({
          render: (width: number) => headerLines(theme, width, ctx),
          invalidate: () => {},
        }));
      } catch {
        // older host without a custom header: keep the default header
      }
    }
    if (ctx.hasUI && ctx.mode === "tui") {
      tickTimer = setInterval(() => {
        if (!uiTui || !isViewportTUI(uiTui) || uiTui.mode !== "fullscreen") return;
        const { columns, rows } = uiTui.terminal;
        const left = railFits(columns, rows);
        const right = sideVisible && columns >= SIDE_MIN_COLS && rows >= 28;
        const agents = agentViews.size > 0;
        syncProjectPill();
        const run = lastCtx ? runState(lastCtx) : "idle";
        // The cat (rail), the agents column and the `⠋ working` spinner are
        // layout components: they need a real render to advance their frames.
        if (left || agents || run === "thinking" || run === "working") {
          uiTui.requestRender();
          return;
        }
        // Nothing is animating: the sidebar's live numbers (cpu/ram, clock) are
        // the only moving parts, and a second of lag on them is invisible.
        const now = Date.now();
        if (right && now - sideTickAt >= SIDE_TICK_MS) {
          sideTickAt = now;
          uiTui.requestRender();
        }
      }, SPIN_MS);
      (tickTimer as unknown as { unref?: () => void }).unref?.();
      void refreshMcp(ctx);
      mcpTimer = setInterval(() => void refreshMcp(ctx), MCP_PROBE_MS);
      (mcpTimer as unknown as { unref?: () => void }).unref?.();
      gitTimer = setInterval(() => {
        if (lastCtx) void refreshBranch(lastCtx);
      }, PILL_GIT_MS);
      (gitTimer as unknown as { unref?: () => void }).unref?.();
      inputUnsubscribe = ctx.ui.onTerminalInput((data) => {
        // Global alias: ctrl+k / ctrl+j move like arrows on every screen —
        // overlay lists, native selectors and the prompt editor alike.
        const alias = arrowAlias(data);
        if (alias) return { data: alias };
        if (hasBlockingOverlay()) return undefined;
        // Native selectors (question/confirm/settings) replace the editor in the
        // layout instead of opening an overlay. Only handle editor shortcuts
        // while our editor actually owns focus, otherwise Enter/Tab get eaten.
        const focusOf = (
          uiTui as unknown as { getFocusedComponent?: () => Component | null } | undefined
        )?.getFocusedComponent;
        if (focusOf && boardEditor && focusOf.call(uiTui) !== boardEditor) return undefined;
        const scrollable = Boolean(uiTui && isViewportTUI(uiTui) && uiTui.mode === "fullscreen");
        const text = ctx.ui.getEditorText();
        if (scrollable && data === "g" && text === "g") {
          ctx.ui.setEditorText("");
          chatScrollTop();
          return { consume: true };
        }
        if (text.trim() !== "") return undefined;
        if (scrollable && text === "") {
          const columns = uiTui?.terminal.columns ?? 0;
          const rows = uiTui?.terminal.rows ?? 0;
          const railVisible = railFits(columns, rows);
          if (railVisible && data === "[") {
            categoryCursor = (categoryCursor - 1 + navRows().length) % navRows().length;
            uiTui?.requestRender();
            return { consume: true };
          }
          if (railVisible && data === "]") {
            categoryCursor = (categoryCursor + 1) % navRows().length;
            uiTui?.requestRender();
            return { consume: true };
          }
          if (railVisible && matchesKey(data, Key.enter)) {
            void openCategoryAtCursor(ctx);
            return { consume: true };
          }
          if (matchesKey(data, Key.space)) {
            void openLeader(ctx, "space");
            return { consume: true };
          }
        }
        if (scrollable) {
          if (data === "G") {
            chatScrollBottom();
            return { consume: true };
          }
          if (matchesKey(data, "ctrl+e")) {
            chatScroll(1);
            return { consume: true };
          }
          if (matchesKey(data, "ctrl+y")) {
            chatScroll(-1);
            return { consume: true };
          }
          if (matchesKey(data, "ctrl+d")) {
            chatScroll(halfPage());
            return { consume: true };
          }
          if (matchesKey(data, "ctrl+u")) {
            chatScroll(-halfPage());
            return { consume: true };
          }
          if (matchesKey(data, "ctrl+f")) {
            chatScroll(pageSize());
            return { consume: true };
          }
          if (matchesKey(data, "ctrl+b")) {
            chatScroll(-pageSize());
            return { consume: true };
          }
        }
        if (data === "\t") {
          cycleProfile(ctx);
          return { consume: true };
        }
        return undefined;
      });
    }
    refresh(ctx);
    void refreshBranch(ctx);
  });

  pi.on("agent_start", async (_event, ctx) => {
    agentActive = true;
    toolActive = 0;
    thinkingActive = true;
    turnStart = Date.now();
    turnTokens = 0;
    turnCost = 0;
    lastTurnMs = 0;
    // A queued follow-up keeps the running task clock; a fresh prompt starts one.
    if (taskStart === 0) taskStart = Date.now();
    runTransient = undefined;
    refresh(ctx);
  });
  pi.on("agent_end", async (_event, ctx) => {
    agentActive = false;
    toolActive = 0;
    thinkingActive = false;
    lastTurnMs = turnStart > 0 ? Date.now() - turnStart : lastTurnMs;
    turnStart = 0;
    lastTaskMs = taskStart > 0 ? Date.now() - taskStart : lastTaskMs;
    taskStart = 0;
    if (!runTransient || runTransient.state !== "error") {
      runTransient = { state: "done", until: Date.now() + 2500 };
    }
    refresh(ctx);
    void refreshBranch(ctx);
  });
  pi.on("turn_start", async (_event, ctx) => {
    if (agentActive) {
      thinkingActive = true;
      turnStart = Date.now();
    }
    refresh(ctx);
  });
  pi.on("message_start", async (event, ctx) => {
    const role = (event.message as { role?: string }).role;
    if (role === "assistant" && toolActive === 0) thinkingActive = true;
    // The prompt is the task's start line, even before the agent run spins up.
    if (role === "user" && taskStart === 0) taskStart = Date.now();
    refresh(ctx);
  });
  pi.on("message_update", async (event, ctx) => {
    const type = event.assistantMessageEvent?.type;
    if (type === "thinking_start") setThinking(true, ctx);
    else if (type === "thinking_end" || type === "text_start") setThinking(false, ctx);
  });
  pi.on("tool_execution_start", async (_event, ctx) => {
    toolActive += 1;
    thinkingActive = false;
    if (turnStart === 0) turnStart = Date.now();
    refresh(ctx);
  });
  pi.on("tool_execution_end", async (event, ctx) => {
    toolActive = Math.max(0, toolActive - 1);
    if (event.isError) runTransient = { state: "error", until: Date.now() + 5000 };
    refresh(ctx);
  });
  pi.on("message_end", async (event, ctx) => {
    const role = (event.message as { role?: string }).role;
    if (role === "assistant") thinkingActive = false;
    refresh(ctx);
  });
  pi.on("turn_end", async (_event, ctx) => refresh(ctx));
  pi.on("session_tree", async (_event, ctx) => {
    usageSeen = 0;
    sessionCost = 0;
    turnTokens = 0;
    turnCost = 0;
    lastTurnMs = 0;
    taskStart = 0;
    lastTaskMs = 0;
    lastUser = "";
    lastAssistant = "";
    messageCount = 0;
    // Fork / navigate: the chip expands so the new session is obvious.
    revealSession(3000);
    refresh(ctx);
  });
  pi.on("model_select", async (_event, ctx) => refresh(ctx));
  pi.on("thinking_level_select", async (_event, ctx) => refresh(ctx));
  // `/name` and other session-info edits must reach the header card and make the
  // floating chip expand, which caches the name.
  pi.on("session_info_changed", async (_event, ctx) => {
    revealSession(3000);
    refresh(ctx);
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    inputUnsubscribe?.();
    inputUnsubscribe = undefined;
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = undefined;
    }
    if (mcpTimer) {
      clearInterval(mcpTimer);
      mcpTimer = undefined;
    }
    if (gitTimer) {
      clearInterval(gitTimer);
      gitTimer = undefined;
    }
    if (uiTui && isViewportTUI(uiTui) && layoutOriginal) {
      uiTui.setLayoutRoot(layoutOriginal);
    }
    pillHandle?.hide();
    pillHandle = undefined;
    pillText = "";
    pillTop = "";
    pillBottom = "";
    pillWidth = 0;
    uiTui = undefined;
    boardEditor = undefined;
    layoutRoot = undefined;
    layoutColumns = undefined;
    layoutOriginal = undefined;
    layoutSidebar = undefined;
    layoutRail = undefined;
    layoutAgents = undefined;
    agentUnsubscribes.forEach((unsubscribe) => unsubscribe());
    agentUnsubscribes = [];
    agentViews.clear();
    agentEnrichedAt = 0;
    footerHidden = false;
    agentActive = false;
    toolActive = 0;
    thinkingActive = false;
    turnStart = 0;
    taskStart = 0;
    lastTaskMs = 0;
    mcpAlarms = 0;
    branchDirty = false;
    sessionRevealUntil = 0;
    if (!ctx.hasUI) return;
    try {
      ctx.ui.setEditorComponent(undefined);
    } catch {
      // ignore: host without custom editor support
    }
    try {
      ctx.ui.setHeader(undefined);
    } catch {
      // ignore: host without custom header support
    }
    ctx.ui.setFooter(undefined);
    ctx.ui.setWidget("pi-board-menu", undefined);
    ctx.ui.setWidget("pi-board-status", undefined);
    ctx.ui.setWidget("pi-board-chat-status", undefined);
    ctx.ui.setWidget("pi-board-probe", undefined);
    ctx.ui.setWidget("pi-board-hints", undefined);
  });
}
