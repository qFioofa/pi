import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export type FeatureId =
  | "context"
  | "status"
  | "cpu"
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
    label: "Context widget",
    hint: "context usage under the editor",
    defaultEnabled: true,
    bind: "alt+shift+f",
  },
  {
    id: "status",
    group: "u",
    groupLabel: "UI / Status",
    label: "Status footer",
    hint: "scope, enabled features, trim profile",
    defaultEnabled: true,
    bind: "alt+shift+u",
  },
  {
    id: "cpu",
    group: "u",
    groupLabel: "UI / Status",
    label: "CPU segment",
    hint: "host load average in status",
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
export const PLAN_TOOLS = [...READONLY_TOOLS, "ask_user_question"];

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

export function saveState(state: BoardState): void {
  const path = statePath();
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  renameSync(temp, path);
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
  if (profile !== "off") {
    const allow = new Set<string>();
    if (profile === "strict") {
      for (const name of CORE_TOOLS) allow.add(name);
      for (const name of enabledToolNames) allow.add(name);
    } else if (profile === "read") {
      for (const name of READONLY_TOOLS) allow.add(name);
      if (featureEnabled(state, "questions")) allow.add("ask_user_question");
    } else if (profile === "plan") {
      for (const name of PLAN_TOOLS) allow.add(name);
    }
    for (const name of [...active]) {
      if (!allow.has(name)) active.delete(name);
    }
  }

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

export function mcpServerCount(pi: { getMcpServers(): unknown }, cwd?: string): number {
  const names = new Set<string>();
  const files = [join(getAgentDir(), "mcp.json")];
  if (cwd) files.push(join(cwd, ".pi", "mcp.json"));

  for (const file of files) {
    if (!existsSync(file)) continue;
    try {
      const data = JSON.parse(readFileSync(file, "utf8")) as {
        mcpServers?: Record<string, { enabled?: boolean }>;
      };
      for (const [name, config] of Object.entries(data.mcpServers ?? {})) {
        if (config?.enabled !== false) names.add(name);
      }
    } catch {
      // ignore malformed files; Pi reports them separately
    }
  }

  try {
    const servers = pi.getMcpServers();
    if (Array.isArray(servers)) {
      for (const server of servers) {
        if (typeof server === "string") names.add(server);
        else if (server && typeof server === "object" && "name" in server) {
          names.add(String((server as { name: unknown }).name));
        }
      }
    } else if (servers && typeof servers === "object") {
      for (const name of Object.keys(servers)) names.add(name);
    }
  } catch {
    // runtime list is best-effort
  }

  return names.size;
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
