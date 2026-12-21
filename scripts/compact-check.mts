#!/usr/bin/env node
/**
 * Invariants for the context readout and auto-compaction.
 *
 *   node scripts/compact-check.mts          # assertions + a summary
 *   node scripts/compact-check.mts --trace  # print every checked case
 *
 * Two bugs live here, and both are contracts now:
 *
 * - Pi reports `getContextUsage().tokens === null` from a compaction until the
 *   next LLM response (its last provider usage describes the pre-compaction
 *   context), so the board printed `n/a` for a whole turn. `contextUsage()` has
 *   to fall back to the projected-context estimate.
 * - `ctx.compact()` is the manual entry point: it aborts the running turn and
 *   never retries it. Calling it from `turn_end` killed a live agent run, so
 *   compaction must never start there — only on `agent_settled`, when the run
 *   is over and aborting is a no-op. Pi core's threshold compaction (which
 *   does not abort) is silenced only by the board toggle.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { estimateTokens } from "@earendil-works/pi-coding-agent";
import {
  compactAt,
  contextUsage,
  ctxMeter,
  ctxShare,
  ctxTone,
  type ContextUsageLike,
} from "../src/agent/extensions/_shared/ctx.ts";
import piCompact from "../src/agent/extensions/pi-compact/index.ts";

const trace = process.argv.slice(2).includes("--trace");
const root = fileURLToPath(new URL("..", import.meta.url));

const base = mkdtempSync(join(tmpdir(), "pi-compact-check-"));
const agentDir = join(base, "agent");
mkdirSync(agentDir, { recursive: true });
process.env.PI_CODING_AGENT_DIR = agentDir;

let failures = 0;
let checks = 0;

function fail(message: string): void {
  failures += 1;
  console.error(`FAIL ${message}`);
}

function expect(value: boolean, message: string): void {
  checks += 1;
  if (!value) fail(message);
  else if (trace) console.log(`ok   ${message}`);
}

function writeBoard(compact: boolean): void {
  writeFileSync(
    join(agentDir, "pi-board.json"),
    `${JSON.stringify({ version: 1, enabled: { compact }, profile: "build", baseTools: [] })}\n`,
  );
}

// --- context usage survives a compaction -----------------------------------
const WINDOW = 1_050_000;

const fresh: ContextUsageLike = { tokens: 120_000, contextWindow: WINDOW };
expect(
  contextUsage({ getContextUsage: () => fresh })?.tokens === 120_000,
  "provider usage is used verbatim when core has it",
);
expect(
  contextUsage({
    getContextUsage: () => ({ tokens: 120_000, contextWindow: WINDOW }),
    sessionManager: { buildSessionProjection: () => ({ messages: [] }) },
  })?.tokens === 120_000,
  "the projection is not consulted while tokens are known",
);
expect(contextUsage(undefined) === undefined, "no context → undefined");
expect(contextUsage({}) === undefined, "no getContextUsage → undefined");

type ProjectedMessage = Parameters<typeof estimateTokens>[0];

const user = { role: "user", content: "x".repeat(400) } as unknown as ProjectedMessage;
const systemOld = { role: "system", content: "y".repeat(4_000) } as unknown as ProjectedMessage;
const systemNew = { role: "system", content: "z".repeat(40) } as unknown as ProjectedMessage;
const messages = [systemOld, user, systemNew];

const post = contextUsage({
  getContextUsage: () => ({ tokens: null, contextWindow: WINDOW }),
  sessionManager: { buildSessionProjection: () => ({ messages }) },
});
const wanted = estimateTokens(systemNew) + estimateTokens(user);
expect(post?.tokens === wanted, `tokens: null → projected estimate (${wanted})`);
expect(
  post?.tokens === wanted && post.tokens < 200,
  "only the current system message is counted, not every historical one",
);
expect(post?.contextWindow === WINDOW, "contextWindow survives the fallback");
expect(ctxShare(post) != null, "share is defined after compaction (no `n/a`)");
expect((ctxMeter(post, 8) ?? "").length === 8, "meter is drawn after compaction");
expect(ctxTone(post) != null, "tone is defined after compaction");

expect(
  contextUsage({
    getContextUsage: () => ({ tokens: null, contextWindow: WINDOW }),
    sessionManager: {
      buildSessionProjection: () => {
        throw new Error("boom");
      },
    },
  })?.tokens === null,
  "a failing projection leaves tokens null instead of throwing",
);
expect(
  contextUsage({ getContextUsage: () => ({ tokens: null, contextWindow: WINDOW }) })?.tokens === null,
  "no session manager → no estimate, still no crash",
);

// The board must go through the resolver: a raw call would print `n/a` again.
const boardSource = readFileSync(join(root, "src/agent/extensions/pi-board/index.ts"), "utf8");
expect(
  !boardSource.includes("getContextUsage"),
  "pi-board reads context through contextUsage(), not raw getContextUsage()",
);
expect(
  (boardSource.match(/contextUsage\(/g) ?? []).length === 3,
  "chip, sidebar and header all read context through contextUsage()",
);

// --- pi-compact never compacts a running turn ------------------------------
type CtxOptions = {
  tokens?: number | null;
  contextWindow?: number;
  hasUI?: boolean;
  sessionName?: string;
  idle?: boolean;
  fail?: boolean;
};

function makeHarness() {
  const handlers: Record<string, (event: unknown, ctx: unknown) => unknown> = {};
  piCompact({
    on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
      handlers[name] = handler;
      return () => {};
    },
  } as unknown as Parameters<typeof piCompact>[0]);

  const state = { compacts: 0, aborts: 0, notices: [] as string[], pending: [] as Array<() => void> };

  function makeCtx(options: CtxOptions = {}) {
    const tokens = options.tokens === undefined ? 320_000 : options.tokens;
    const contextWindow = options.contextWindow ?? WINDOW + 50_000;
    return {
      hasUI: options.hasUI ?? true,
      cwd: base,
      isIdle: () => options.idle ?? true,
      ui: { notify: (message: string) => state.notices.push(message) },
      sessionManager: {
        getSessionName: () => options.sessionName ?? "my session",
        buildSessionProjection: () => ({ messages: [] }),
      },
      getContextUsage: () => ({ tokens, contextWindow, percent: null }),
      abort: () => {
        state.aborts += 1;
      },
      compact: (compactOptions?: { onComplete?: (r: unknown) => void; onError?: (e: Error) => void }) => {
        state.compacts += 1;
        if (options.fail) compactOptions?.onError?.(new Error("summary failed"));
        else state.pending.push(() => compactOptions?.onComplete?.({}));
      },
    };
  }

  return { handlers, state, makeCtx };
}

/** Settled handlers defer by a tick so queued prompts start first. */
async function settle(
  handlers: Record<string, (event: unknown, ctx: unknown) => unknown>,
  ctx: unknown,
): Promise<void> {
  handlers.agent_settled?.({ aborted: false }, ctx);
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Main session over budget, mid-run: compaction must wait for settle. */
{
  writeBoard(true);
  const { handlers, state, makeCtx } = makeHarness();
  const streaming = makeCtx({ tokens: 320_000, idle: false });
  handlers.turn_end?.({}, streaming);
  expect(state.compacts === 0, "turn_end never compacts a live run");
  expect(state.aborts === 0, "turn_end never aborts the main session");
  expect(
    compactAt(WINDOW) === 300_000 && 320_000 > compactAt(WINDOW),
    "the probe is really over the 300k budget",
  );

  const settled = makeCtx({ tokens: 320_000, idle: true });
  await settle(handlers, settled);
  expect(state.compacts === 1, "agent_settled compacts once the run is over");
  handlers.turn_end?.({}, streaming);
  expect(state.compacts === 1, "and turn_end afterwards still does not compact");

  // Second settle while the compaction is streaming: no second one.
  await settle(handlers, settled);
  expect(state.compacts === 1, "a second settle does not stack a compaction in flight");
  state.pending.shift()?.();
  // Right after a compaction core reports tokens: null — that is the stop signal.
  handlers.turn_end?.({}, makeCtx({ tokens: null, idle: true }));
  await settle(handlers, makeCtx({ tokens: null }));
  expect(state.compacts === 1, "tokens: null after a compaction does not trigger another one");
}

/** Under budget: nothing happens anywhere. */
{
  writeBoard(true);
  const { handlers, state, makeCtx } = makeHarness();
  const ctx = makeCtx({ tokens: 120_000 });
  handlers.turn_end?.({}, ctx);
  await settle(handlers, ctx);
  expect(state.compacts === 0, "under the budget nothing compacts");
  expect(state.aborts === 0, "under the budget nothing aborts");
}

/** A compaction that is not idle yet must not run. */
{
  writeBoard(true);
  const { handlers, state, makeCtx } = makeHarness();
  await settle(handlers, makeCtx({ tokens: 320_000, idle: false }));
  expect(state.compacts === 0, "compact() waits for an idle session");
}

/** Failure: no retry on the same size, retry once context grew. */
{
  writeBoard(true);
  const { handlers, state, makeCtx } = makeHarness();
  await settle(handlers, makeCtx({ tokens: 320_000, fail: true }));
  expect(state.compacts === 1, "a failed compaction is reported, not retried immediately");
  await settle(handlers, makeCtx({ tokens: 325_000, fail: true }));
  expect(state.compacts === 1, "same size after a failure: no retry hammering");
  await settle(handlers, makeCtx({ tokens: 340_000 }));
  expect(state.compacts === 2, "10k of new context after a failure: retried");
}

/** Toggle off: no compaction of our own and no core threshold compaction. */
{
  writeBoard(false);
  const { handlers, state, makeCtx } = makeHarness();
  await settle(handlers, makeCtx({ tokens: 320_000 }));
  expect(state.compacts === 0, "auto-compact off: no compaction");

  const threshold = handlers.session_before_compact?.(
    { reason: "threshold", willRetry: false },
    makeCtx(),
  ) as { cancel?: boolean } | undefined;
  expect(threshold?.cancel === true, "auto-compact off: core threshold compaction is cancelled");
  expect(
    handlers.session_before_compact?.({ reason: "manual" }, makeCtx()) === undefined,
    "auto-compact off: /compact still works",
  );
  expect(
    handlers.session_before_compact?.({ reason: "overflow" }, makeCtx()) === undefined,
    "auto-compact off: overflow recovery still works",
  );
}

/** Toggle on: core's threshold compaction runs untouched. */
{
  writeBoard(true);
  const { handlers, makeCtx } = makeHarness();
  expect(
    handlers.session_before_compact?.({ reason: "threshold" }, makeCtx()) === undefined,
    "auto-compact on: core threshold compaction is left alone",
  );
}

/** Subagent ceiling still aborts, and never via a compaction. */
{
  writeBoard(true);
  const { handlers, state, makeCtx } = makeHarness();
  const child = { hasUI: false, sessionName: "reviewer#deadbeef" };

  handlers.turn_end?.({}, makeCtx({ ...child, tokens: 320_000, idle: false }));
  expect(state.compacts === 0, "a child over the budget is not compacted on turn_end");
  expect(state.aborts === 0, "a child under maxTokens is not stopped");

  handlers.turn_end?.({}, makeCtx({ ...child, tokens: 500_000, idle: false }));
  expect(state.aborts === 1, "a child past maxTokens is aborted");
  handlers.turn_end?.({}, makeCtx({ ...child, tokens: 600_000, idle: false }));
  expect(state.aborts === 1, "the ceiling aborts once per session");

  // The ceiling is a safety stop, not part of the auto-compact toggle.
  writeBoard(false);
  const off = makeHarness();
  off.handlers.turn_end?.({}, off.makeCtx({ ...child, tokens: 500_000, idle: false }));
  expect(off.state.aborts === 1, "the ceiling holds even with auto-compact off");
}

rmSync(base, { recursive: true, force: true });

if (failures > 0) {
  console.error(`\n${failures} of ${checks} invariants failed`);
  process.exit(1);
}
console.log(`compact-check: ${checks} invariants hold`);
