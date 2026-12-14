import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export type FeatureId =
  | "context"
  | "compact"
  | "status"
  | "cpu"
  | "ram"
  | "workflows"
  | "agents"
  | "questions"
  | "web"
  | "lens"
  | "mcp"
  | "plantuml"
  | "trim"
  | "debug";

export type TrimProfile = "off" | "strict" | "read" | "plan";

export interface ToolLike {
  name: string;
  exposure?: string;
  sourceInfo?: {
    source?: string;
    path?: string;
  };
}

export interface FeatureDef {
  id: FeatureId;
  group: string;
  groupLabel: string;
  label: string;
  hint: string;
  defaultEnabled: boolean;
  bind?: string;
  tool?: (tool: ToolLike) => boolean;
}

const nameIn = (names: string[]) => (tool: ToolLike) => names.includes(tool.name);
const nameMatch = (re: RegExp) => (tool: ToolLike) => re.test(tool.name);

export const FEATURES: FeatureDef[] = [
  {
    id: "context",
    group: "f",
    groupLabel: "Find / Context",
    label: "Context segment",
    hint: "context usage in the status bar",
    defaultEnabled: true,
    bind: "alt+shift+f",
  },
  {
    id: "compact",
    group: "f",
    groupLabel: "Find / Context",
    label: "Auto-compact 300k",
    hint: "compact at 300k tokens (60% of a smaller window)",
    defaultEnabled: true,
  },
  {
    id: "status",
    group: "u",
    groupLabel: "UI / Status",
    label: "Status bar",
    hint: "mode, tools, model above the chat",
    defaultEnabled: true,
    bind: "alt+shift+u",
  },
  {
    id: "cpu",
    group: "u",
    groupLabel: "UI / Status",
    label: "CPU segment",
    hint: "host load average in the sidebar",
    defaultEnabled: true,
  },
  {
    id: "ram",
    group: "u",
    groupLabel: "UI / Status",
    label: "RAM segment",
    hint: "host memory usage in the sidebar",
    defaultEnabled: true,
  },
  {
    id: "workflows",
    group: "i",
    groupLabel: "AI / Agents",
    label: "Workflows (DAG)",
    hint: "workflow + workflow_control tools",
    defaultEnabled: true,
    bind: "alt+shift+w",
    tool: nameMatch(/^workflow(_control)?$/),
  },
  {
    id: "agents",
    group: "i",
    groupLabel: "AI / Agents",
    label: "Subagents",
    hint: "Agent / subagent tools",
    defaultEnabled: true,
    bind: "alt+shift+a",
    tool: nameMatch(/^(agent|subagent|spawn_agent|steer_subagent|contact_supervisor)$/i),
  },
  {
    id: "questions",
    group: "i",
    groupLabel: "AI / Agents",
    label: "Questions",
    hint: "ask_user_question tool",
    defaultEnabled: true,
    bind: "alt+shift+q",
    tool: nameIn(["ask_user_question"]),
  },
  {
    id: "web",
    group: "w",
    groupLabel: "Workspace / Web",
    label: "Web search",
    hint: "web_search / web_fetch / fetch tools",
    defaultEnabled: true,
    tool: nameMatch(/^(web_|fetch|browse|source_check|get_search_content)/i),
  },
  {
    id: "lens",
    group: "c",
    groupLabel: "Code / Quality",
    label: "Code lens / LSP",
    hint: "pi-lens tools and language diagnostics",
    defaultEnabled: true,
    bind: "alt+shift+l",
    tool: (tool) =>
      tool.name.startsWith("lens_") ||
      tool.name.startsWith("lsp_") ||
      Boolean(tool.sourceInfo?.path?.includes("pi-lens")),
  },
  {
    id: "mcp",
    group: "d",
    groupLabel: "Diagnostics / MCP",
    label: "MCP tools",
    hint: "tools from mcp.json",
    defaultEnabled: true,
    bind: "alt+shift+m",
    tool: (tool) =>
      tool.name.startsWith("mcp__") ||
      tool.sourceInfo?.path === "builtin:mcp",
  },
  {
    id: "debug",
    group: "d",
    groupLabel: "Diagnostics / MCP",
    label: "Debug status",
    hint: "show active tool count and profile",
    defaultEnabled: false,
  },
  {
    id: "plantuml",
    group: "p",
    groupLabel: "PlantUML",
    label: "PlantUML tool",
    hint: "render .puml to SVG/PNG",
    defaultEnabled: true,
    bind: "alt+shift+p",
    tool: nameIn(["plantuml"]),
  },
  {
    id: "trim",
    group: "t",
    groupLabel: "Trim / Toggle",
    label: "Strict allowlist",
    hint: "core tools + enabled features only",
    defaultEnabled: false,
    bind: "alt+shift+t",
  },
];

export const CORE_TOOLS = ["read", "grep", "find", "ls", "edit", "write", "bash"];
export const READONLY_TOOLS = ["read", "grep", "find", "ls"];
/**
 * Writes stay available in every profile: `pi-sandbox` confines them to
 * `/tmp/pi` outside build instead of removing the tools, so plan mode can
 * sketch, run and iterate on a copy without touching the project.
 */
export const SANDBOX_WRITE_TOOLS = ["edit", "write"];
export const READ_TOOLS = [...READONLY_TOOLS, ...SANDBOX_WRITE_TOOLS];

export interface BoardState {
  version: 1;
  enabled: Record<FeatureId, boolean>;
  profile: TrimProfile;
  baseTools: string[];
}

export function defaultState(): BoardState {
  return {
    version: 1,
    enabled: Object.fromEntries(
      FEATURES.map((feature) => [feature.id, feature.defaultEnabled]),
    ) as Record<FeatureId, boolean>,
    profile: "off",
    baseTools: [],
  };
}

export function statePath(): string {
  return join(getAgentDir(), "pi-board.json");
}

/**
 * The mode belongs to a session, not to the machine. Two Pi processes share
 * `pi-board.json`; before, the last `/mode` written there was also the mode
 * every other process's sandbox and board read. Keep the shared file for
 * feature toggles, but persist each session's profile under its own id so
 * concurrent sessions cannot steal each other's mode.
 */
export const DEFAULT_PROFILE: TrimProfile = "off";

export interface SessionManagerLike {
  getSessionId?: () => string;
  getSessionName?: () => string | undefined;
  getEntries?: () => readonly unknown[];
  getHeader?: () => { parentSession?: string } | null;
}

export interface SessionContextLike {
  hasUI?: boolean;
  sessionManager?: SessionManagerLike;
}

function isTrimProfile(value: unknown): value is TrimProfile {
  return value === "off" || value === "strict" || value === "read" || value === "plan";
}

function sessionProfilesDir(): string {
  return join(getAgentDir(), "pi-board-modes");
}

function sessionProfilePath(sessionId: string): string {
  return join(sessionProfilesDir(), `${sessionId}.json`);
}

export function loadSessionProfile(sessionId: string | undefined): TrimProfile | undefined {
  if (!sessionId) return undefined;
  const path = sessionProfilePath(sessionId);
  if (!existsSync(path)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as { profile?: unknown };
    return isTrimProfile(raw.profile) ? raw.profile : undefined;
  } catch {
    return undefined;
  }
}

export function saveSessionProfile(
  sessionId: string | undefined,
  profile: TrimProfile,
): void {
  if (!sessionId) return;
  const path = sessionProfilePath(sessionId);
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ profile }, null, 2)}\n`, "utf8");
  renameSync(temp, path);
}

/** Latest mode a session recorded in its own entries (survives resume/fork). */
export function profileFromEntries(entries: readonly unknown[]): TrimProfile | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index] as {
      type?: string;
      customType?: string;
      data?: { profile?: unknown };
    };
    if (entry?.type === "custom" && entry.customType === "pi-board:mode" && isTrimProfile(entry.data?.profile)) {
      return entry.data.profile;
    }
  }
  return undefined;
}

/**
 * Session id encoded in a session file name (`<timestamp>_<id>.jsonl`). The
 * timestamp has no underscores, so the first underscore is the delimiter.
 */
function sessionIdFromFile(file: string | undefined): string | undefined {
  if (!file) return undefined;
  const name = basename(file).replace(/\.jsonl$/, "");
  const separator = name.indexOf("_");
  return separator >= 0 ? name.slice(separator + 1) : undefined;
}

function parentProfile(manager: SessionManagerLike | undefined): TrimProfile | undefined {
  const parentFile = manager?.getHeader?.()?.parentSession;
  return loadSessionProfile(sessionIdFromFile(parentFile));
}

/** Set by the interactive session so spawned subagents inherit its mode. */
let hostProfile: TrimProfile | undefined;

export function setHostProfile(profile: TrimProfile): void {
  hostProfile = profile;
}

function isSubagent(ctx: SessionContextLike | undefined): boolean {
  if (!ctx || ctx.hasUI !== false) return false;
  const name = ctx.sessionManager?.getSessionName?.();
  return typeof name === "string" && /#[0-9a-f]{8}$/.test(name);
}

/**
 * Mode for the given session: its own entry/file first, then the parent it was
 * forked or spawned from, then the host process's mode for subagents, then the
 * default. Never the last mode another process happened to write.
 */
export function resolveSessionProfile(ctx: SessionContextLike | undefined): TrimProfile {
  const manager = ctx?.sessionManager;
  const id = manager?.getSessionId?.();
  if (!id) return hostProfile ?? loadState().profile;

  const saved = loadSessionProfile(id);
  if (saved) return saved;

  const fromEntries = manager?.getEntries ? profileFromEntries(manager.getEntries()) : undefined;
  if (fromEntries) return fromEntries;

  const parent = parentProfile(manager);
  if (parent) return parent;

  if (isSubagent(ctx)) return hostProfile ?? loadState().profile;
  return DEFAULT_PROFILE;
}

export function loadState(): BoardState {
  const fallback = defaultState();
  const path = statePath();
  if (!existsSync(path)) return fallback;

  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<BoardState>;
    return {
      version: 1,
      enabled: {
        ...fallback.enabled,
        ...(raw.enabled ?? {}),
      },
      profile: raw.profile ?? (raw.enabled?.trim ? "strict" : fallback.profile),
      baseTools: Array.isArray(raw.baseTools) ? raw.baseTools : [],
    };
  } catch {
    return fallback;
  }
}

export function saveState(state: BoardState, sessionId?: string): void {
  const path = statePath();
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  renameSync(temp, path);
  saveSessionProfile(sessionId, state.profile);
}

export function featureEnabled(state: BoardState, id: FeatureId): boolean {
  return state.enabled[id] ?? FEATURES.find((feature) => feature.id === id)?.defaultEnabled ?? false;
}

export function featureById(id: FeatureId): FeatureDef | undefined {
  return FEATURES.find((feature) => feature.id === id);
}

export function matchingTools(allTools: ToolLike[], feature: FeatureDef): string[] {
  if (!feature.tool) return [];
  return allTools.filter(feature.tool).map((tool) => tool.name);
}

export function computeActiveTools(allTools: ToolLike[], state: BoardState): string[] {
  const allNames = new Set(allTools.map((tool) => tool.name));
  const base = state.baseTools.length > 0 ? state.baseTools : CORE_TOOLS;
  const active = new Set(base.filter((name) => allNames.has(name)));
  const enabledToolNames = new Set<string>();

  for (const feature of FEATURES) {
    const names = matchingTools(allTools, feature);
    if (featureEnabled(state, feature.id)) {
      const add =
        feature.id === "mcp"
          ? allTools
              .filter(feature.tool ?? (() => false))
              .filter((tool) => tool.exposure === "direct" || state.baseTools.includes(tool.name))
              .map((tool) => tool.name)
          : names;
      for (const name of names) enabledToolNames.add(name);
      for (const name of add) active.add(name);
    } else {
      for (const name of names) active.delete(name);
    }
  }

  const profile = state.profile;
  if (profile !== "off" && profile !== "plan") {
    const allow = new Set<string>();
    if (profile === "read") {
      for (const name of READ_TOOLS) allow.add(name);
      if (featureEnabled(state, "questions")) allow.add("ask_user_question");
    } else {
      for (const name of CORE_TOOLS) allow.add(name);
      for (const name of enabledToolNames) allow.add(name);
    }
    for (const name of [...active]) {
      if (!allow.has(name)) active.delete(name);
    }
  }
  // plan keeps build's toolset: running tests, `rg` and the renderer is the
  // point of planning, and `pi-sandbox` — not a missing tool — is what keeps
  // /tmp/pi the only writable place. Removing bash here is what made the old
  // plan mode read-only and useless.

  return [...active];
}

export function applyState(
  pi: { getAllTools(): ToolLike[]; setActiveTools(names: string[]): void },
  state: BoardState,
): string[] {
  const active = computeActiveTools(pi.getAllTools(), state);
  pi.setActiveTools(active);
  return active;
}

export function readCpuLoad(): string {
  try {
    return readFileSync("/proc/loadavg", "utf8").split(" ")[0] ?? "n/a";
  } catch {
    return "n/a";
  }
}

export interface RamUsage {
  percent: number | null;
  usedGb: number | null;
  totalGb: number | null;
  /** Resident memory of the Pi process itself, in MiB. */
  selfMb: number | null;
}

export function readRam(): RamUsage {
  try {
    const raw = readFileSync("/proc/meminfo", "utf8");
    const field = (key: string): number | undefined => {
      const match = raw.match(new RegExp(`^${key}:\\s+(\\d+)`, "m"));
      return match ? Number(match[1]) : undefined;
    };
    const selfMb = process.memoryUsage().rss / 1024 / 1024;
    const totalKb = field("MemTotal");
    const availableKb = field("MemAvailable") ?? field("MemFree");
    if (!totalKb || availableKb == null) {
      return { percent: null, usedGb: null, totalGb: null, selfMb };
    }
    const usedKb = Math.max(0, totalKb - availableKb);
    return {
      percent: (usedKb / totalKb) * 100,
      usedGb: usedKb / 1024 / 1024,
      totalGb: totalKb / 1024 / 1024,
      selfMb,
    };
  } catch {
    return { percent: null, usedGb: null, totalGb: null, selfMb: null };
  }
}

/** Live server state: proven by tools first, then by the reachability probe. */
export type McpState = "connected" | "failed" | "needs-auth" | "unknown";

export interface McpServerInfo {
  name: string;
  exposure: string;
  enabled: boolean;
  transport: "http" | "stdio";
  /** URL for http servers, `command arg …` for stdio ones. */
  target: string;
  /** Non-hidden `mcp__<server>__*` tools: proof that the server connected. */
  tools: number;
  state: McpState;
  /** Short reason for `failed` / `needs-auth`, e.g. `econnrefused` or `http 401`. */
  detail?: string;
}

export interface McpProbe {
  state: McpState;
  detail?: string;
}

interface McpServerConfig {
  enabled?: boolean;
  exposure?: string;
  url?: string;
  command?: string;
  args?: string[];
}

/** Probe results keyed by server name; refreshed by the board, read by the sidebar. */
const mcpProbes = new Map<string, McpProbe>();

export function setMcpProbe(name: string, probe: McpProbe | undefined): void {
  if (probe) mcpProbes.set(name, probe);
  else mcpProbes.delete(name);
}

/** `mcp__<namespace>__<tool>` prefix for a server, mirroring Pi's naming. */
function mcpToolPrefix(name: string): string {
  return `mcp__${name.replace(/[^A-Za-z0-9_]/g, "_")}__`;
}

function mcpTransport(config: McpServerConfig | undefined): {
  transport: "http" | "stdio";
  target: string;
} {
  if (config?.url) return { transport: "http", target: config.url };
  const command = [config?.command ?? "", ...(config?.args ?? [])].join(" ").trim();
  return { transport: "stdio", target: command };
}

export function mcpServerInfos(
  pi: { getMcpServers(): unknown; getAllTools?(): ToolLike[] },
  cwd?: string,
): McpServerInfo[] {
  const configs = new Map<string, McpServerConfig>();
  const files = [join(getAgentDir(), "mcp.json")];
  if (cwd) files.push(join(cwd, ".pi", "mcp.json"));

  for (const [index, file] of files.entries()) {
    if (!existsSync(file)) continue;
    try {
      const data = JSON.parse(readFileSync(file, "utf8")) as {
        mcpServers?: Record<string, McpServerConfig>;
      };
      for (const [name, config] of Object.entries(data.mcpServers ?? {})) {
        if (config?.enabled === false) {
          // A project override can switch off a user-level server.
          if (index > 0) configs.delete(name);
          continue;
        }
        // A project entry replaces the user-level entry with the same name.
        configs.set(name, { ...configs.get(name), ...config });
      }
    } catch {
      // ignore malformed files; Pi reports them separately
    }
  }

  try {
    const servers = pi.getMcpServers();
    const list: unknown[] = Array.isArray(servers)
      ? servers
      : servers && typeof servers === "object"
        ? Object.entries(servers).map(([name, config]) => ({ name, config }))
        : [];
    for (const server of list) {
      if (typeof server === "string") {
        if (!configs.has(server)) configs.set(server, {});
        continue;
      }
      if (!server || typeof server !== "object") continue;
      const name = String((server as { name?: unknown }).name ?? "");
      if (!name) continue;
      const config = (server as { config?: McpServerConfig }).config;
      configs.set(name, { ...configs.get(name), ...config });
    }
  } catch {
    // runtime list is best-effort
  }

  let tools: ToolLike[] = [];
  try {
    tools = pi.getAllTools?.() ?? [];
  } catch {
    // tool list is best-effort; probes still describe reachability
  }

  const infos = [...configs].map(([name, config]): McpServerInfo => {
    const prefix = mcpToolPrefix(name);
    const live = tools.filter(
      (tool) => tool.name.startsWith(prefix) && tool.exposure !== "hidden",
    ).length;
    const probe = mcpProbes.get(name);
    const state: McpState = live > 0 ? "connected" : probe?.state ?? "unknown";
    return {
      name,
      exposure: config?.exposure ?? "codemode",
      enabled: true,
      ...mcpTransport(config),
      tools: live,
      state,
      detail: state === "connected" ? undefined : probe?.detail,
    };
  });

  return infos.sort((a, b) => a.name.localeCompare(b.name));
}

const MCP_INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "pi-board", version: "1" },
  },
});

/** `econnrefused` / `timeout` — short enough for the 32-column sidebar. */
function shortError(error: unknown): string {
  const source = error as { name?: string; code?: string; cause?: { code?: string } } | undefined;
  const code = source?.cause?.code ?? source?.code;
  if (code) return code.toLowerCase();
  if (source?.name === "TimeoutError" || source?.name === "AbortError") return "timeout";
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0].toLowerCase().slice(0, 20);
}

/**
 * One MCP `initialize` per http server: cheapest honest answer to "is it up".
 * stdio servers cannot be probed this way, so they keep whatever the tools say.
 */
export async function probeMcpServers(
  servers: Pick<McpServerInfo, "name" | "transport" | "target">[],
  timeoutMs = 2000,
): Promise<void> {
  await Promise.all(
    servers.map(async (server) => {
      if (server.transport !== "http" || !server.target) return;
      try {
        const response = await fetch(server.target, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: MCP_INITIALIZE,
          signal: AbortSignal.timeout(timeoutMs),
        });
        try {
          await response.body?.cancel();
        } catch {
          // an already consumed body is fine
        }
        if (response.ok) setMcpProbe(server.name, { state: "connected" });
        else if (response.status === 401 || response.status === 403) {
          setMcpProbe(server.name, { state: "needs-auth", detail: `http ${response.status}` });
        } else {
          setMcpProbe(server.name, { state: "failed", detail: `http ${response.status}` });
        }
      } catch (error) {
        setMcpProbe(server.name, { state: "failed", detail: shortError(error) });
      }
    }),
  );
}

export function mcpServerNames(
  pi: { getMcpServers(): unknown; getAllTools?(): ToolLike[] },
  cwd?: string,
): string[] {
  return mcpServerInfos(pi, cwd).map((server) => server.name);
}

export function mcpServerCount(
  pi: { getMcpServers(): unknown; getAllTools?(): ToolLike[] },
  cwd?: string,
): number {
  return mcpServerInfos(pi, cwd).length;
}

export function scopeLabel(ctx: {
  cwd: string;
  isProjectTrusted?: () => boolean;
}): "project" | "global" {
  const projectFiles = [
    join(ctx.cwd, ".pi", "settings.json"),
    join(ctx.cwd, ".pi", "mcp.json"),
    join(ctx.cwd, ".pi", "extensions"),
  ];
  const hasProject = projectFiles.some((path) => existsSync(path));
  return hasProject && Boolean(ctx.isProjectTrusted?.()) ? "project" : "global";
}
