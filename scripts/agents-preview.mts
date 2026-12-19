#!/usr/bin/env node
/**
 * Text preview + invariants for the right-hand subagents column.
 *
 *   node scripts/agents-preview.mts             # column + one detail card
 *   node scripts/agents-preview.mts --width 34  # another panel width
 *
 * The column is fed by the same code the TUI runs: `ingestAgentEvent`,
 * `liveAgentViews` and `agentColumnLines` are exported from `pi-board` for this
 * check. It prints with a no-op theme (styles become plain text), so the shape
 * — header, rows, truncation, retention — is what gets verified, not the
 * palette (that is `theme-sync --check`).
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  AGENT_KEEP_MS,
  agentColumnLines,
  agentDetailLines,
  ingestAgentEvent,
  liveAgentViews,
  type AgentView,
} from "../src/agent/extensions/pi-board/index.ts";

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : argv[index + 1];
};
const width = Number(flag("width") ?? 30);
const strip = (value: string): string => value.replace(/\x1b\[[0-9;]*m/g, "");
const plain = {
  style: (text: string) => text,
  fg: (_color: string, text: string) => text,
  bold: (text: string) => text,
  colors: {},
} as unknown as Theme;

const now = Date.now();
const views = new Map<string, AgentView>();
const feed = (channel: string, data: Record<string, unknown>) =>
  ingestAgentEvent(views, channel, data, now);

feed("subagents:started", {
  id: "agent-reviewer-1",
  type: "reviewer",
  description: "review the auth diff",
  status: "running",
  depth: 1,
  startedAt: now - 12_000,
});
for (let turn = 0; turn < 3; turn += 1) {
  feed("subagents:usage", {
    id: "agent-reviewer-1",
    type: "reviewer",
    usage: { input: 3000, output: 1000, cacheWrite: 0, cacheRead: 99_999, cost: { total: 0.01 } },
  });
}
feed("subagents:compacted", {
  id: "agent-reviewer-1",
  type: "reviewer",
  status: "running",
  compactionCount: 1,
});
const live = liveAgentViews(views, now)[0];
live.ctxPercent = 34;

feed("subagents:completed", {
  id: "agent-explore-1",
  type: "Explore",
  description: "find the routes that render the board",
  status: "completed",
  depth: 1,
  startedAt: now - 8_000,
  completedAt: now - 1_000,
  tokens: { total: 3_200 },
});
feed("subagents:started", {
  id: "agent-nested-1",
  type: "general-purpose",
  description: "check the migration",
  status: "running",
  depth: 2,
  parentAgentId: "agent-reviewer-1",
  startedAt: now - 3_000,
});

const rows = liveAgentViews(views, now);
const lines = agentColumnLines(plain, width, 40, rows);
console.log(`\n── agents column (${width} cols) ──`);
for (const line of lines) console.log(strip(line).replace(/\s+$/, ""));

console.log("\n── detail card ──");
for (const line of agentDetailLines(plain, live)) console.log(line);

const failures: string[] = [];
const check = (ok: boolean, message: string) => {
  if (!ok) failures.push(message);
};
const text = strip(lines.join("\n"));
check(text.includes("agents · 2/3"), "header should count active/total (2/3)");
check(text.includes("reviewer"), "running agent is listed");
check(text.includes("Explore"), "completed agent is listed");
check(text.includes("3 turns"), "turns come from subagents:usage");
check(text.includes("12k"), "tokens accumulate from subagents:usage deltas (cacheRead excluded)");
check(text.includes("↻1"), "compactions come from subagents:compacted");
check(text.includes("34%"), "ctx% is rendered");
check(live.cost > 0.029 && live.cost < 0.031, "cost accumulates from subagents:usage deltas");
check(text.includes("│   ✦ general-purpose"), "nested agent is indented");
check(
  lines.every((line) => strip(line).length <= width),
  `every line fits ${width} columns`,
);
check(agentColumnLines(plain, width, 4, rows).length < lines.length, "row budget truncates");
check(
  liveAgentViews(views, now + AGENT_KEEP_MS + 1).length === 2,
  "finished agents expire, running ones stay",
);
check(!strip(lines.join("")).includes("undefined"), "no undefined leaks into the column");

if (failures.length > 0) {
  console.error(`\n✕ ${failures.length} check(s) failed:`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`\n✓ ${lines.length} column lines, checks passed`);
