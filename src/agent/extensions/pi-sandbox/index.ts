/**
 * pi-sandbox — one write boundary for every mode.
 *
 * build (`off`) writes anywhere. plan, read and strict write only inside
 * `/tmp/pi` (`PI_SANDBOX` overrides the root): copy a project file there, edit
 * the copy, run it, and the repository stays clean. The policy is the mode, so
 * the model cannot talk its way past it — `/mode build` is the only way to
 * write the project, and that is a human decision.
 *
 *   edit/write/lsp_fix(path)   path must resolve inside the root
 *   bash                       redirections + write commands must resolve inside
 *
 * `_shared/sandbox.ts` holds the pure half (paths, shell heuristics);
 * `scripts/sandbox-check.mts` is its test bench.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readdirSync } from "node:fs";
import { resolveSessionProfile, type TrimProfile } from "../_shared/features.ts";
import {
  SANDBOX_ROOT,
  bashWritesOutsideSandbox,
  ensureSandbox,
  insideSandbox,
  isSandboxed,
} from "../_shared/sandbox.ts";

/** Tools whose `path` is a write target. `read`/`grep`/`find` are reads. */
const WRITE_TOOLS = new Set([
  "edit",
  "write",
  "apply_patch",
  "multiedit",
  "multi_edit",
  "patch",
  "create_file",
  "replace_in_file",
  "str_replace",
  "append_file",
]);

const PATH_KEYS = [
  "path",
  "file_path",
  "filePath",
  "filepath",
  "file",
  "target",
  "target_file",
  "targetFile",
  "output_path",
  "outputPath",
] as const;

function pathsOf(input: Record<string, unknown>): string[] {
  const found: string[] = [];
  for (const key of PATH_KEYS) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) found.push(value.trim());
    else if (Array.isArray(value)) {
      for (const item of value) if (typeof item === "string" && item.trim()) found.push(item.trim());
    }
  }
  return found;
}

/** `write: true` turns the LSP fix helpers into editors too. */
function isWriteTool(toolName: string, input: Record<string, unknown>): boolean {
  if (WRITE_TOOLS.has(toolName)) return true;
  if (toolName === "lsp_fix" || toolName === "lens_fix") return input.write === true;
  return false;
}

function blocked(profile: TrimProfile, lines: string[]): { block: true; reason: string } {
  return {
    block: true,
    reason: [
      `pi-sandbox · ${profile} mode writes only inside ${SANDBOX_ROOT}`,
      ...lines.map((line) => `  ${line}`),
      `Copy what you need first: cp <path> ${SANDBOX_ROOT}/ then work on the copy.`,
      "/mode build lifts the boundary; it is how the project itself gets edited.",
    ].join("\n"),
  };
}

export default function piSandbox(pi: ExtensionAPI) {
  function profile(ctx?: ExtensionContext): TrimProfile {
    // The mode is per session: read this session's record so another Pi
    // process switching `/mode` cannot widen or narrow this sandbox. Falls
    // back to the session's parent / the subagent host when no record exists.
    try {
      return resolveSessionProfile(ctx);
    } catch {
      return "off";
    }
  }

  pi.on("session_start", () => {
    ensureSandbox();
  });

  pi.on("tool_call", (event, ctx: ExtensionContext) => {
    const mode = profile(ctx);
    if (!isSandboxed(mode)) return undefined;

    const input = (event.input ?? {}) as Record<string, unknown>;

    if (event.toolName === "bash") {
      const command = typeof input.command === "string" ? input.command : "";
      if (!command) return undefined;
      const violations = bashWritesOutsideSandbox(command, ctx.cwd);
      if (violations.length === 0) return undefined;
      const shown = violations.slice(0, 4).map((hit) => `bash: ${trim(hit.segment)} → ${hit.target}`);
      if (violations.length > shown.length) shown.push(`… ${violations.length - shown.length} more`);
      return blocked(mode, shown);
    }

    if (!isWriteTool(event.toolName, input)) return undefined;
    const outside = pathsOf(input).filter((path) => !insideSandbox(path, ctx.cwd));
    if (outside.length === 0) return undefined;
    return blocked(
      mode,
      outside.map((path) => `${event.toolName}: ${path}`),
    );
  });

  pi.registerCommand("sandbox", {
    description: "Write boundary for plan/read/strict modes (status)",
    handler: async (args: string, ctx: ExtensionContext) => {
      const verb = args.trim().split(/\s+/)[0];
      if (verb && verb !== "status") {
        if (ctx.hasUI) ctx.ui.notify("usage: /sandbox [status]", "warning");
        return;
      }
      const mode = profile();
      let entries = 0;
      try {
        entries = readdirSync(SANDBOX_ROOT).length;
      } catch {
        // Not created yet; `ensureSandbox` runs at session start.
      }
      if (!ctx.hasUI) return;
      ctx.ui.notify(
        [
          `sandbox ${SANDBOX_ROOT} · ${entries} entries`,
          `mode ${mode} · ${isSandboxed(mode) ? "writes confined to the sandbox" : "writes anywhere"}`,
          "guarded: edit · write · lsp_fix(write) · bash redirections, rm/mv/cp/tee/mkdir,",
          "sed -i, git writers, formatters, find -delete, dd, tar -x",
          "not a jail: inline interpreters are refused, compiled helpers are not",
        ].join("\n"),
        "info",
      );
    },
  });
}

function trim(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 90 ? `${flat.slice(0, 87)}…` : flat;
}
