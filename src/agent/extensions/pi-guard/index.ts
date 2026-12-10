/**
 * pi-guard — the `permission` block from the opencode config, expressed as a
 * Pi extension.
 *
 * Pi core has no permission system: tool calls run with the privileges of the
 * process, and project trust only decides which resources load. This extension
 * adds the one opencode behaviour that actually mattered — destructive bash
 * commands stop and ask instead of running because the model felt confident.
 *
 *   deny   `kamal setup*`, `kamal server bootstrap*`, `terraform apply*`,
 *          `kubectl delete*`
 *   ask    `git push*`, `kamal deploy*`, `git reset --hard*`,
 *          `docker system prune*`, `rails db:drop*`
 *
 * `rm -rf` is deliberately absent: outside build the path boundary in
 * `extensions/pi-sandbox` already refuses deletes that reach the project, and
 * inside build the user asked for the delete to run instead of prompting.
 *
 * It also carries opencode's `tool_output` ceiling: a tool result longer than
 * `maxLines`/`maxBytes` is cut with a note naming the guard, so a runaway `cat`
 * cannot eat the context window.
 *
 * State: `~/.pi/agent/pi-guard.json` (`mode`, `output`). Runtime toggles —
 * `/guard status|on|off|output on|output off|list`.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Action = "ask" | "deny";

interface Rule {
  /** opencode-style glob, matched against one command segment. */
  glob: string;
  action: Action;
  note: string;
}

interface GuardState {
  mode: "on" | "off";
  output: boolean;
  maxLines: number;
  maxBytes: number;
}

const RULES: Rule[] = [
  { glob: "kamal setup*", action: "deny", note: "provisions remote servers" },
  { glob: "kamal server bootstrap*", action: "deny", note: "provisions remote servers" },
  { glob: "terraform apply*", action: "deny", note: "applies infrastructure changes" },
  { glob: "kubectl delete*", action: "deny", note: "deletes cluster resources" },
  { glob: "git push*", action: "ask", note: "publishes commits" },
  { glob: "kamal deploy*", action: "ask", note: "deploys to a remote" },
  { glob: "git reset --hard*", action: "ask", note: "discards working-tree changes" },
  { glob: "docker system prune*", action: "ask", note: "deletes images and volumes" },
  { glob: "rails db:drop*", action: "ask", note: "drops a database" },
];

const DEFAULTS: GuardState = { mode: "on", output: true, maxLines: 600, maxBytes: 30_000 };

/** `sudo`, `doas` and `VAR=value` prefixes that hide the real command word. */
const PREFIX = /^(?:sudo|doas)\s+|^[A-Za-z_][A-Za-z0-9_]*=\S*\s+/;

function statePath(): string {
  return join(getAgentDir(), "pi-guard.json");
}

function loadState(): GuardState {
  try {
    const raw = JSON.parse(readFileSync(statePath(), "utf8")) as Partial<GuardState>;
    return {
      mode: raw.mode === "off" ? "off" : "on",
      output: raw.output !== false,
      maxLines: typeof raw.maxLines === "number" && raw.maxLines > 0 ? raw.maxLines : DEFAULTS.maxLines,
      maxBytes: typeof raw.maxBytes === "number" && raw.maxBytes > 0 ? raw.maxBytes : DEFAULTS.maxBytes,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function saveState(state: GuardState): void {
  try {
    writeFileSync(statePath(), `${JSON.stringify(state, null, 2)}\n`, "utf8");
  } catch {
    // A read-only agent dir must not break a turn; runtime toggles still work.
  }
}

/** One shell statement each: chains and pipes cannot smuggle a denied word in. */
function segments(command: string): string[] {
  return command
    .split(/\n|&&|\|\||;|\|/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function core(segment: string): string {
  let value = segment.trim();
  for (;;) {
    const next = value.replace(PREFIX, "");
    if (next === value) return value;
    value = next.trim();
  }
}

function globToRegExp(glob: string): RegExp {
  const body = glob
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}$`, "i");
}

const COMPILED = RULES.map((rule) => ({ ...rule, re: globToRegExp(rule.glob) }));

function match(command: string): { rule: Rule; segment: string } | null {
  const cores = segments(command).map(core);
  for (const action of ["deny", "ask"] as const) {
    for (const rule of COMPILED) {
      if (rule.action !== action) continue;
      for (const segment of cores) {
        if (rule.re.test(segment)) return { rule, segment };
      }
    }
  }
  return null;
}

function clamp(text: string, state: GuardState): string | null {
  const bytes = Buffer.byteLength(text, "utf8");
  const lines = text.split("\n").length;
  if (lines <= state.maxLines && bytes <= state.maxBytes) return null;

  let kept = text;
  if (lines > state.maxLines) {
    kept = kept.split("\n").slice(0, state.maxLines).join("\n");
  }
  if (Buffer.byteLength(kept, "utf8") > state.maxBytes) {
    kept = Buffer.from(kept, "utf8").subarray(0, state.maxBytes).toString("utf8");
  }
  const droppedLines = lines - kept.split("\n").length;
  const droppedBytes = bytes - Buffer.byteLength(kept, "utf8");
  return `${kept}\n\n[pi-guard] output truncated: dropped ${droppedLines} lines / ${droppedBytes} bytes (limit ${state.maxLines} lines, ${state.maxBytes} bytes). Narrow the command or raise the limit in pi-guard.json.`;
}

export default function (pi: ExtensionAPI) {
  let state = loadState();
  /** Rules the user already approved for this session. */
  const approved = new Set<string>();

  pi.on("tool_call", async (event, ctx: ExtensionContext) => {
    if (state.mode === "off") return undefined;
    if (event.toolName !== "bash") return undefined;

    const command = typeof event.input.command === "string" ? event.input.command : "";
    if (!command) return undefined;

    const hit = match(command);
    if (hit == null) return undefined;
    if (hit.rule.action === "ask" && approved.has(hit.rule.glob)) return undefined;

    const label = `${hit.rule.action === "deny" ? "blocked" : "confirm"} · ${hit.rule.note}`;
    const preview = hit.segment.length > 160 ? `${hit.segment.slice(0, 157)}…` : hit.segment;

    if (!ctx.hasUI) {
      return {
        block: true,
        reason: `pi-guard ${label}: \`${preview}\` needs a human, and there is no UI to ask. Re-run interactively, or remove the rule in pi-guard.json.`,
      };
    }

    const choices =
      hit.rule.action === "deny"
        ? ["Block", "Run once anyway"]
        : ["Allow once", "Allow for this session", "Block"];
    const choice = await ctx.ui.select(`pi-guard · ${label}\n\n  ${preview}\n\n${hit.rule.glob}`, choices);

    if (choice == null || choice === "Block") {
      return { block: true, reason: `pi-guard: ${hit.rule.note} blocked by the user` };
    }
    if (choice === "Allow for this session") approved.add(hit.rule.glob);
    return undefined;
  });

  pi.on("tool_result", (event) => {
    if (!state.output) return undefined;

    // Only a single text part is safe to rewrite: replacing one part of a mixed
    // result would leave the rest describing output that is no longer there.
    const parts = event.content as unknown as Array<{ type?: string; text?: string }>;
    if (!Array.isArray(parts) || parts.length !== 1) return undefined;
    const part = parts[0];
    if (part?.type !== "text" || typeof part.text !== "string") return undefined;

    const cut = clamp(part.text, state);
    if (cut == null) return undefined;

    return { content: [{ ...part, text: cut }] as typeof event.content };
  });

  pi.registerCommand("guard", {
    description: "Bash permission gate + tool-output ceiling (status|on|off|output on|output off|list|limits)",
    handler: async (args: string, ctx: ExtensionContext) => {
      const [verb, value] = args.trim().split(/\s+/);
      const say = (text: string): void => {
        if (ctx.hasUI) ctx.ui.notify(text, "info");
      };

      switch (verb) {
        case "on":
        case "off":
          state = { ...state, mode: verb };
          saveState(state);
          say(`pi-guard ${verb === "on" ? "enabled" : "disabled"} — ${statePath()}`);
          return;
        case "output":
          if (value === "on" || value === "off") {
            state = { ...state, output: value === "on" };
            saveState(state);
            say(`pi-guard output ceiling ${value}`);
            return;
          }
          say(`output ceiling is ${state.output ? "on" : "off"} — use /guard output on|off`);
          return;
        case "limits": {
          const lines = Number(value);
          if (Number.isFinite(lines) && lines > 0) {
            state = { ...state, maxLines: Math.floor(lines) };
            saveState(state);
            say(`pi-guard max lines = ${state.maxLines}`);
            return;
          }
          say(`limits: ${state.maxLines} lines, ${state.maxBytes} bytes — use /guard limits <lines>`);
          return;
        }
        case "list":
          say(
            COMPILED.map((rule) => `${rule.action.padEnd(4)} ${rule.glob} — ${rule.note}`).join("\n"),
          );
          return;
        case undefined:
        case "status":
          say(
            [
              `guard ${state.mode} · output ${state.output ? "on" : "off"} (${state.maxLines} lines / ${state.maxBytes} bytes)`,
              `${approved.size === 0 ? "no session approvals" : `approved this session: ${[...approved].join(", ")}`}`,
              `${COMPILED.filter((r) => r.action === "deny").length} deny rules · ${COMPILED.filter((r) => r.action === "ask").length} ask rules`,
              statePath(),
            ].join("\n"),
          );
          return;
        default:
          say("usage: /guard [status|on|off|output on|output off|list|limits <lines>]");
      }
    },
  });
}
