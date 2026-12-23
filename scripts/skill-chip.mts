#!/usr/bin/env node
/**
 * Invariants for the skill chip (`extensions/pi-skill`).
 *
 *   node scripts/skill-chip.mts          # assertions + the rendered chip
 *   node scripts/skill-chip.mts --rows   # also print the chip at each width
 *
 * The dangerous part of the extension is the `input` handler: a bare
 * `/skill:name` must be swallowed (no turn), anything else must pass through or
 * be prefixed with exactly one `/skill:`. That is pure logic, so it runs here
 * against a fake `pi`/`ctx` — a rename in `_shared/` or a changed Pi event
 * shape fails this script instead of surprising you mid-chat.
 */

import { visibleWidth } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import piSkill from "../src/agent/extensions/pi-skill/index.ts";

const argv = process.argv.slice(2);
const rows = argv.includes("--rows");

type Handler = (event: InputEventLike, ctx: ExtensionContext) => unknown;
interface InputEventLike {
  type: "input";
  text: string;
  source: "interactive" | "rpc" | "extension";
  images?: unknown[];
}

const handlers: Record<string, Handler> = {};
const commands: Record<string, { handler(args: string, ctx: ExtensionContext): Promise<void> }> = {};
const widgets: Record<string, unknown> = {};
const notices: string[] = [];

const skills = [
  { name: "skill:plantuml", description: "Render diagrams", source: "skill", sourceInfo: {} },
  { name: "skill:ascii-animation", description: "ASCII art", source: "skill", sourceInfo: {} },
  { name: "continue", description: "continue", source: "extension", sourceInfo: {} },
];

const fakePi = {
  on: (name: string, handler: Handler) => {
    handlers[name] = handler;
    return () => {};
  },
  registerCommand: (name: string, options: (typeof commands)[string]) => {
    commands[name] = options;
  },
  registerShortcut: () => {},
  events: { emit: () => {} },
  getCommands: () => skills,
};

piSkill(fakePi as unknown as ExtensionAPI);

const ctx = {
  hasUI: true,
  mode: "tui",
  ui: {
    setWidget: (id: string, content: unknown) => {
      if (content === undefined) delete widgets[id];
      else widgets[id] = content;
    },
    notify: (message: string) => notices.push(message),
    select: async () => undefined,
  },
} as unknown as ExtensionContext;

const theme = {
  style: (value: string) => value,
  fg: (_color: string, value: string) => value,
} as unknown as Theme;

const chip = (width = 80): string | null => {
  const factory = widgets["pi-skill-chip"] as
    | ((tui: unknown, theme: Theme) => { render(width: number): string[] })
    | undefined;
  return factory ? factory({}, theme).render(width)[0] : null;
};

const input = (text: string, source: InputEventLike["source"] = "interactive", images?: unknown[]) =>
  handlers.input({ type: "input", text, source, images }, ctx) as
    | { action: string; text?: string; images?: unknown[] }
    | undefined;

const command = (args: string) => commands.skill.handler(args, ctx);

let failures = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
};

/** 1. A bare `/skill:name` is the auto-send we are replacing: swallow it. */
let result = await input("  /skill:plantuml ");
check("bare skill → handled (no turn)", result?.action === "handled", JSON.stringify(result));
check("chip appears", (chip() ?? "").includes("skill:plantuml"), chip()?.trim() ?? "no chip");

/** 2. The chip plus text becomes exactly one `/skill:` prefix and clears. */
result = await input("нарисуй схему");
check(
  "chip + text → transform",
  result?.action === "transform" && result.text === "/skill:plantuml нарисуй схему",
  JSON.stringify(result),
);
check("chip cleared after send", chip() === null);

/** 3. Unknown names must reach core, which owns the "unknown command" error. */
result = await input("/skill:nope");
check("unknown skill → continue", result?.action === "continue", JSON.stringify(result));
check("no chip for unknown skill", chip() === null);

/** 4. Messages injected by extensions must never loop through the chip. */
await command("plantuml");
check("attach via /skill", (chip() ?? "").includes("skill:plantuml"));
result = await input("от агента", "extension");
check("extension source → continue", result?.action === "continue", JSON.stringify(result));
check("chip kept for extension source", (chip() ?? "").includes("skill:plantuml"));

/** 5. A line that already carries its own skill command is core's business. */
result = await input("/skill:ascii-animation hero");
check("explicit skill → continue", result?.action === "continue", JSON.stringify(result));
check("chip cleared on explicit skill", chip() === null);

/** 6. `/skill <prefix>` attaches, `/skill off` detaches. */
await command("ascii");
check("prefix attach", (chip() ?? "").includes("skill:ascii-animation"), chip()?.trim() ?? "");
await command("off");
check("/skill off detaches", chip() === null);

/** 7. Images survive the transform. */
await command("plantuml");
const images = [{ type: "image", data: "x", mimeType: "image/png" }];
result = await input("task", "interactive", images);
check("images preserved", JSON.stringify(result?.images) === JSON.stringify(images), JSON.stringify(result));

/** 8. A fresh session starts with no chip. */
await command("plantuml");
await handlers.session_start({ type: "session_start" } as unknown as InputEventLike, ctx);
check("session_start clears chip", chip() === null);

/** 9. The chip line never exceeds the terminal width (`fit` contract). */
await command("ascii-animation");
const widths = [1, 2, 10, 20, 40, 80, 120];
const widthsOk = widths.every((width) => visibleWidth(chip(width) ?? "") === width);
check("chip fits every width", widthsOk, widths.map((w) => `${w}:${visibleWidth(chip(w) ?? "")}`).join(" "));

/** 10. `/skill ` completion offers real skills only. */
const completions = commands.skill as unknown as {
  getArgumentCompletions(prefix: string): Array<{ value: string }> | null;
};
const declined = completions.getArgumentCompletions("pla");
check("completion filters", declined?.length === 1 && declined[0].value === "plantuml", JSON.stringify(declined));

if (rows) {
  console.log("\nchip row:");
  for (const width of widths) console.log(`  ${String(width).padStart(3)} │${chip(width)}│`);
  console.log("\nnotices:");
  for (const notice of notices) console.log(`  · ${notice}`);
}

console.log(failures === 0 ? "\nok — no invariant violations" : `\n${failures} invariant violation(s)`);
process.exit(failures === 0 ? 0 : 1);
