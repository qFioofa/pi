#!/usr/bin/env node
/**
 * Invariants for the write boundary (`extensions/pi-sandbox`).
 *
 *   node scripts/sandbox-check.mts          # assertions + a summary
 *   node scripts/sandbox-check.mts --trace  # print every violation
 *
 * The sandbox is a heuristic over a command line, so the cases below *are* the
 * contract: what plan/read/strict must refuse (a delete or redirect that lands
 * in the project) and what it must allow (running tests, copying into /tmp/pi,
 * `git status`). A new shell form goes here before it goes into the module.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SANDBOX_ROOT,
  bashWritesOutsideSandbox,
  canonicalPath,
  ensureSandbox,
  insideSandbox,
} from "../src/agent/extensions/_shared/sandbox.ts";
import { saveSessionProfile } from "../src/agent/extensions/_shared/features.ts";
import piSandbox from "../src/agent/extensions/pi-sandbox/index.ts";

const trace = process.argv.slice(2).includes("--trace");

const base = mkdtempSync(join(tmpdir(), "pi-sandbox-check-"));
const root = join(base, "sandbox");
const cwd = join(base, "project");

mkdirSync(root, { recursive: true });
mkdirSync(join(cwd, "src"), { recursive: true });
writeFileSync(join(cwd, "src", "a.rb"), "puts 1\n");

let failures = 0;
let checks = 0;

function fail(message: string): void {
  failures += 1;
  console.error(`FAIL ${message}`);
}

function expectFree(command: string): void {
  checks += 1;
  const hits = bashWritesOutsideSandbox(command, cwd, root);
  if (hits.length > 0) fail(`should pass: ${command}\n  ${hits.map((hit) => `${hit.segment} → ${hit.target}`).join("\n  ")}`);
  else if (trace) console.log(`ok   pass  ${command}`);
}

function expectBlocked(command: string, expected?: string): void {
  checks += 1;
  const hits = bashWritesOutsideSandbox(command, cwd, root);
  if (hits.length === 0) {
    fail(`should be blocked: ${command}`);
    return;
  }
  if (expected && !hits.some((hit) => hit.target === expected || hit.target.includes(expected))) {
    fail(`blocked for the wrong reason: ${command} → ${hits.map((hit) => hit.target).join(", ")}`);
    return;
  }
  if (trace) console.log(`ok   block ${command} → ${hits.map((hit) => hit.target).join(", ")}`);
}

function expect(value: boolean, message: string): void {
  checks += 1;
  if (!value) fail(message);
  else if (trace) console.log(`ok   path  ${message}`);
}

// --- reads and commands that write nothing --------------------------------
expectFree("ls -la");
expectFree("rg -n 'foo bar' src");
expectFree("git status");
expectFree("git log --oneline -5");
expectFree("bundle exec rspec spec/models");
expectFree("sh -c 'echo ok'");
expectFree("sed -n 1,10p src/a.rb");
expectFree("find . -name '*.rb'");
expectFree("rg 'a > b' src");
expectFree("echo done > /dev/null");
expectFree("echo done 2>&1 | cat");
expectFree("mktemp");
expectFree("node -v");

// --- writes that stay inside /tmp/pi --------------------------------------
expectFree(`cp src/a.rb ${root}/`);
expectFree(`cp -r src ${root}/src`);
expectFree(`touch ${root}/a.txt`);
expectFree(`echo hi > ${root}/out.txt`);
expectFree(`echo hi 2> ${root}/err.txt`);
expectFree(`npm test > ${root}/log 2>&1`);
expectFree(`cd ${root} && rm -rf build`);
expectFree(`cd ${root} && git checkout .`);
expectFree(`cd ${root} && git -C . reset --hard`);
expectFree(`mkdir -p ${root}/work/x`);
expectFree(`node ${root}/x.mjs`);
expectFree(`sed 's/a/b/' src/a.rb > ${root}/a.rb`);
expectFree(`ln -s /etc/hostname ${root}/link`);
expectFree(`chmod 755 ${root}/x`);
expectFree(`cat src/a.rb | tee ${root}/copy`);

// --- writes that reach the project ----------------------------------------
expectBlocked("rm -rf src", "src");
expectBlocked("rm -rf /", "/");
expectBlocked("rm -fr node_modules");
expectBlocked("echo hi > src/a.txt", "src/a.txt");
expectBlocked("echo hi >> src/a.txt", "src/a.txt");
expectBlocked(`cp ${root}/a.rb src/b.rb`, "src/b.rb");
expectBlocked(`mv src/a.rb ${root}/`, "src/a.rb");
expectBlocked("sed -i 's/a/b/' src/a.rb", "src/a.rb");
expectBlocked("cd src && git reset --hard", "src");
expectBlocked("git -C src checkout .", "src");
expectBlocked("git commit -am x", cwd);
expectBlocked("python3 -c 'print(1)'", "inline code");
expectBlocked("node -e 'require(\"fs\")'", "inline code");
expectBlocked("sh -c 'echo x > src/y'", "src/y");
expectBlocked("cat src/a | tee src/b", "src/b");
expectBlocked("chmod 777 src", "src");
expectBlocked("mkdir src/new", "src/new");
expectBlocked("find src -delete", "src");
expectBlocked("dd if=/dev/zero of=src/x bs=1 count=1", "src/x");
expectBlocked("bundle exec rubocop -a", cwd);
expectBlocked("prettier --write src/a.ts", "src/a.ts");
expectBlocked("sudo rm -rf /var", "/var");
expectBlocked("sudo -u root rm -rf /var", "/var");
expectBlocked("echo a > ../outside.txt", "../outside.txt");
expectBlocked("ln -s /etc/passwd src/passwd", "src/passwd");
expectBlocked("ruby -i -pe 'sub(/a/, \"b\")' src/a.rb", "src/a.rb");
expectBlocked("unzip bundle.zip", cwd);
expectBlocked("tar -xf src.tar", cwd);
expectBlocked("npm install", cwd);
expectBlocked("bundle install", cwd);
expectBlocked("pip install -r requirements.txt", cwd);
expectBlocked("sudo apt install vim", cwd);
expectFree("npm test");
expectFree(`cd ${root} && npm install`);
expectFree("git config --get user.name");
expectBlocked("git config user.name x", cwd);

// --- paths ---------------------------------------------------------------
expect(insideSandbox(join(root, "a.txt"), cwd, root), "a direct child is inside");
expect(insideSandbox(root, cwd, root), "the root itself is inside");
expect(!insideSandbox(`${root}x/a.txt`, cwd, root), "a sibling with the root as prefix is outside");
expect(!insideSandbox(join(root, "..", "..", "etc", "passwd"), cwd, root), ".. cannot climb out");
expect(!insideSandbox("~/secrets", cwd, root), "the home directory is outside");
expect(insideSandbox("../sandbox/a.txt", cwd, root), "a relative path can resolve inside");
expect(canonicalPath(join(root, "a", "..", "b"), cwd) === join(root, "b"), "canonicalPath normalizes ..");

symlinkSync(cwd, join(root, "escape"));
expect(!insideSandbox(join(root, "escape", "src", "a.rb"), cwd, root), "a symlink out of the root is outside");

// --- the hook wiring: modes gate tools, not the module -------------------
// The extension reads the mode from pi-board.json on every call, so a temp
// agent dir is enough to drive it exactly like Pi does.
const agentDir = join(base, "agent");
mkdirSync(agentDir, { recursive: true });
process.env.PI_CODING_AGENT_DIR = agentDir;

const handlers: Record<string, (event: unknown, context: unknown) => unknown> = {};
const commands: Record<string, unknown> = {};

piSandbox({
  on: (name: string, handler: (event: unknown, context: unknown) => unknown) => {
    handlers[name] = handler;
    return () => {};
  },
  registerCommand: (name: string, options: unknown) => {
    commands[name] = options;
  },
} as unknown as Parameters<typeof piSandbox>[0]);

function setMode(profile: string): void {
  writeFileSync(
    join(agentDir, "pi-board.json"),
    `${JSON.stringify({ version: 1, enabled: {}, profile, baseTools: [] })}\n`,
  );
}

const hookCtx = { cwd, hasUI: false };

function callTool(toolName: string, input: Record<string, unknown>): boolean {
  const result = handlers.tool_call?.({ toolName, input }, hookCtx) as
    | { block?: boolean }
    | undefined;
  return result?.block === true;
}

const sandboxedFile = join(SANDBOX_ROOT, "probe.txt");
ensureSandbox();

setMode("plan");
expect(callTool("edit", { path: "src/a.rb" }), "plan blocks edit in the project");
expect(!callTool("edit", { path: sandboxedFile }), "plan allows edit inside the sandbox");
expect(callTool("write", { path: join(cwd, "src", "b.rb"), content: "" }), "plan blocks write in the project");
expect(!callTool("write", { path: join(SANDBOX_ROOT, "b.rb"), content: "" }), "plan allows write in the sandbox");
expect(!callTool("read", { path: "src/a.rb" }), "reads are never sandboxed");
expect(callTool("bash", { command: "rm -rf src" }), "plan blocks a delete in the project");
expect(!callTool("bash", { command: "git status" }), "plan allows git status");
expect(!callTool("bash", { command: `cp src/a.rb ${SANDBOX_ROOT}/a.rb` }), "plan allows copying into the sandbox");
expect(callTool("bash", { command: "echo x > src/a.rb" }), "plan blocks a redirect into the project");
expect(callTool("lsp_fix", { path: "src/a.rb", write: true }), "lsp_fix(write) is an editor");
expect(!callTool("lsp_fix", { path: "src/a.rb" }), "lsp_fix preview stays free");

setMode("read");
expect(callTool("edit", { path: "src/a.rb" }), "read blocks edit in the project");
expect(!callTool("edit", { path: sandboxedFile }), "read allows edit in the sandbox");

setMode("strict");
expect(callTool("bash", { command: `mv src/a.rb ${join(base, "elsewhere")}` }), "strict blocks a move out of the sandbox");

setMode("off");
expect(!callTool("edit", { path: "src/a.rb" }), "build edits the project");
expect(!callTool("bash", { command: "rm -rf src" }), "build runs rm -rf without the sandbox");

// --- mode is per session --------------------------------------------------
// Two Pi processes share ~/.pi/agent; the sandbox must read the mode of the
// session in ctx, not the last profile another session wrote to pi-board.json.
function sessionContext(id: string) {
  return {
    cwd,
    hasUI: true,
    sessionManager: {
      getSessionId: () => id,
      getSessionName: () => id,
      getEntries: () => [],
      getHeader: () => null,
    },
  };
}

function callToolAs(id: string, toolName: string, input: Record<string, unknown>): boolean {
  const result = handlers.tool_call?.({ toolName, input }, sessionContext(id)) as
    | { block?: boolean }
    | undefined;
  return result?.block === true;
}

saveSessionProfile("session-a", "plan");
saveSessionProfile("session-b", "off");
expect(
  callToolAs("session-a", "edit", { path: "src/a.rb" }),
  "session A in plan blocks a project edit",
);
expect(
  !callToolAs("session-b", "edit", { path: "src/a.rb" }),
  "session B in build edits the project despite A's plan",
);

saveSessionProfile("session-b", "strict");
expect(
  callToolAs("session-a", "edit", { path: "src/a.rb" }),
  "session A stays plan after B switches",
);
expect(
  callToolAs("session-b", "edit", { path: "src/a.rb" }),
  "session B strict blocks a project edit",
);

expect("sandbox" in commands, "/sandbox is registered");

rmSync(base, { recursive: true, force: true });

if (failures > 0) {
  console.error(`\n${failures}/${checks} sandbox invariants failed`);
  process.exit(1);
}
console.log(`sandbox: ${checks} invariants hold (root ${root.replace(base, "<tmp>")}, build writes anywhere)`);
