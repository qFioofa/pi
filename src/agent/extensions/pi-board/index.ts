import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
  FEATURES,
  applyState,
  featureEnabled,
  loadState,
  mcpServerCount,
  readCpuLoad,
  saveState,
  scopeLabel,
  type BoardState,
  type FeatureId,
  type TrimProfile,
} from "../_shared/features.ts";

const PLANTUML_SCHEMA = Type.Object({
  source: Type.String({ description: "PlantUML source text" }),
  name: Type.Optional(Type.String({ description: "Output file name without extension" })),
  format: Type.Optional(Type.String({ description: "svg or png (default svg)" })),
});

const PROFILE_ORDER: TrimProfile[] = ["off", "strict", "read", "plan"];

function safeName(value: string | undefined): string {
  const cleaned = (value ?? "diagram").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "diagram";
}

function statusLine(pi: ExtensionAPI, state: BoardState, ctx: ExtensionContext): string {
  const parts: string[] = [];
  if (state.enabled.status) {
    parts.push(`scope:${scopeLabel(ctx)}`);
    if (state.enabled.cpu) parts.push(`cpu:${readCpuLoad()}`);
    if (state.enabled.mcp) parts.push(`mcp:${mcpServerCount(pi, ctx.cwd)}`);
    const on = FEATURES.filter((feature) => feature.tool && featureEnabled(state, feature.id)).map(
      (feature) => feature.id,
    );
    if (on.length > 0) parts.push(`on:${on.join("·")}`);
    if (state.profile !== "off") parts.push(`trim:${state.profile}`);
    if (state.enabled.debug) parts.push(`tools:${pi.getActiveTools().length}`);
  }
  return parts.length > 0 ? `board ${parts.join(" ")}` : "";
}

export default function piBoard(pi: ExtensionAPI) {
  let state = loadState();
  let lastCtx: ExtensionContext | undefined;

  function refresh(ctx: ExtensionContext) {
    lastCtx = ctx;
    if (!ctx.hasUI) return;
    const line = statusLine(pi, state, ctx);
    ctx.ui.setStatus("pi-board", line || undefined);

    if (state.enabled.context) {
      const usage = ctx.getContextUsage();
      const tokens = usage?.tokens;
      ctx.ui.setWidget(
        "pi-board-context",
        [tokens == null ? "ctx n/a" : `ctx ${tokens.toLocaleString()} tok`],
        { placement: "belowEditor" },
      );
    } else {
      ctx.ui.setWidget("pi-board-context", undefined);
    }
  }

  function apply(ctx: ExtensionContext) {
    applyState(pi, state);
    saveState(state);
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
    if (ctx.hasUI) ctx.ui.notify(`trim profile: ${state.profile}`, "info");
  }

  function summary(ctx: ExtensionContext): string {
    const enabled = FEATURES.filter((feature) => featureEnabled(state, feature.id))
      .map((feature) => feature.id)
      .join(", ");
    return [
      `scope: ${scopeLabel(ctx)}`,
      `enabled: ${enabled || "none"}`,
      `trim: ${state.profile}`,
      `cpu: ${readCpuLoad()}`,
      `mcp: ${mcpServerCount(pi, ctx.cwd)}`,
      "docs: docs/board.puml",
    ].join(" · ");
  }

  async function showPanel(ctx: ExtensionContext, group?: string): Promise<void> {
    if (ctx.mode !== "tui") {
      ctx.ui.notify(summary(ctx), "info");
      return;
    }

    const initial = group ? FEATURES.findIndex((feature) => feature.group === group) : 0;
    await ctx.ui.custom<void>((tui, theme, _keybindings, done) => {
      let cursor = initial >= 0 ? initial : 0;
      let showHelp = false;
      let cachedWidth: number | undefined;
      let cachedLines: string[] | undefined;

      const invalidate = () => {
        cachedWidth = undefined;
        cachedLines = undefined;
      };

      const groupLetters = [...new Set(FEATURES.map((feature) => feature.group))];

      const render = (width: number): string[] => {
        if (cachedLines && cachedWidth === width) return cachedLines;

        const lines: string[] = [];
        lines.push(theme.fg("accent", theme.bold("Quick Access · nVim leader = SPACE")));
        lines.push(
          theme.fg(
            "dim",
            "ctrl+space / ctrl+; open · j/k move · space toggle · letters jump · P profile · ? help · esc close",
          ),
        );
        lines.push("");

        let lastGroup = "";
        FEATURES.forEach((feature, index) => {
          if (feature.group !== lastGroup) {
            lastGroup = feature.group;
            lines.push(theme.fg("accent", `${feature.group}  ${feature.groupLabel}`));
          }
          const selected = index === cursor;
          const enabled =
            feature.id === "trim" ? state.profile !== "off" : featureEnabled(state, feature.id);
          const marker = selected ? theme.fg("accent", "> ") : "  ";
          const box = enabled ? theme.fg("success", "[x]") : theme.fg("dim", "[ ]");
          const padded = feature.label.padEnd(24);
          const label = enabled ? padded : theme.fg("dim", padded);
          const bind = theme.fg("dim", feature.bind ?? `panel:${feature.group}`);
          lines.push(`  ${marker}${box} ${label} ${bind}`);
        });

        lines.push("");
        lines.push(
          theme.fg(
            "dim",
            `profile: ${state.profile} · scope: ${scopeLabel(ctx)} · cpu: ${readCpuLoad()} · mcp: ${mcpServerCount(pi, ctx.cwd)}`,
          ),
        );

        if (showHelp) {
          lines.push("");
          lines.push(theme.fg("accent", "Keymap (nVim which-key groups)"));
          for (const group of groupLetters) {
            const features = FEATURES.filter((feature) => feature.group === group)
              .map((feature) => feature.label)
              .join(", ");
            const groupLabel = FEATURES.find((feature) => feature.group === group)?.groupLabel ?? group;
            lines.push(theme.fg("muted", `  ${group}  ${groupLabel} — ${features}`));
          }
          lines.push(theme.fg("dim", "  ctrl+space / ctrl+;  open panel"));
          lines.push(theme.fg("dim", "  space / enter       toggle selected"));
          lines.push(theme.fg("dim", "  j/k, up/down         move"));
          lines.push(theme.fg("dim", "  P                    cycle trim profile"));
          lines.push(theme.fg("dim", "  ?                    toggle this help"));
          lines.push(theme.fg("dim", "  esc / q              close"));
        }

        cachedWidth = width;
        cachedLines = lines.map((line) => truncateToWidth(line, width));
        return cachedLines;
      };

      return {
        render,
        handleInput(data: string): void {
          if (matchesKey(data, Key.escape) || matchesKey(data, "q")) {
            done();
            return;
          }
          if (matchesKey(data, "?")) {
            showHelp = !showHelp;
            invalidate();
            tui.requestRender();
            return;
          }
          if (matchesKey(data, Key.up) || matchesKey(data, "k")) {
            cursor = (cursor - 1 + FEATURES.length) % FEATURES.length;
            invalidate();
            tui.requestRender();
            return;
          }
          if (matchesKey(data, Key.down) || matchesKey(data, "j")) {
            cursor = (cursor + 1) % FEATURES.length;
            invalidate();
            tui.requestRender();
            return;
          }
          if (matchesKey(data, Key.space) || matchesKey(data, Key.enter)) {
            toggle(FEATURES[cursor].id, ctx);
            invalidate();
            tui.requestRender();
            return;
          }
          if (data === "P" || matchesKey(data, "shift+p")) {
            cycleProfile(ctx);
            invalidate();
            tui.requestRender();
            return;
          }
          for (const group of groupLetters) {
            if (matchesKey(data, group)) {
              const index = FEATURES.findIndex((feature) => feature.group === group);
              if (index >= 0) cursor = index;
              invalidate();
              tui.requestRender();
              return;
            }
          }
        },
        invalidate,
      };
    });
  }

  pi.events.on("pi-board:refresh", () => {
    state = loadState();
    if (lastCtx) refresh(lastCtx);
  });

  pi.registerCommand("quick", {
    description: "Quick access panel: toggle features and inspect nVim-style bindings",
    handler: async (args, ctx) => showPanel(ctx, args.trim()),
  });

  pi.registerCommand("board", {
    description: "Show the pi-board summary",
    handler: async (_args, ctx) => {
      if (ctx.mode === "tui") {
        await showPanel(ctx);
      } else {
        ctx.ui.notify(summary(ctx), "info");
      }
    },
  });

  pi.registerCommand("trim-status", {
    description: "Show the current trim profile",
    handler: async (_args, ctx) => {
      ctx.ui.notify(`trim profile: ${state.profile} · tools: ${pi.getActiveTools().length}`, "info");
    },
  });

  pi.registerShortcut("ctrl+space", {
    description: "Open quick access panel",
    handler: async (ctx) => showPanel(ctx),
  });

  pi.registerShortcut("ctrl+;", {
    description: "Open quick access panel (nVim command mode)",
    handler: async (ctx) => showPanel(ctx),
  });

  for (const feature of FEATURES) {
    if (!feature.bind) continue;
    pi.registerShortcut(feature.bind, {
      description: `Toggle ${feature.label}`,
      handler: async (ctx) => {
        toggle(feature.id, ctx);
        if (ctx.hasUI) {
          ctx.ui.notify(`${feature.label}: ${featureEnabled(state, feature.id) ? "on" : "off"}`, "info");
        }
      },
    });
  }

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
      const outDir = join(ctx.cwd, "docs", "rendered");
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

  pi.on("session_start", async (_event, ctx) => {
    state = loadState();
    if (state.baseTools.length === 0) {
      state.baseTools = pi.getActiveTools();
      saveState(state);
    }
    applyState(pi, state);
    refresh(ctx);
  });

  pi.on("agent_end", async (_event, ctx) => refresh(ctx));
  pi.on("tool_execution_end", async (_event, ctx) => refresh(ctx));

  pi.on("session_shutdown", async (_event, ctx) => {
    if (!ctx.hasUI) return;
    ctx.ui.setStatus("pi-board", undefined);
    ctx.ui.setWidget("pi-board-context", undefined);
  });
}
