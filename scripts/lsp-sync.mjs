#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// lsp-sync — pi-lsp built-in catalog → src/agent/pi-lsp.json
//
// pi-lsp ships 30 built-in servers, but a user config *replaces* that map
// wholesale — there is no merge. A hand-written file with one Ruby entry would
// silently delete Go, Rust, Nix and everything else, so the whole catalog is
// materialised here instead and only the stack this config actually targets is
// overridden on top.
//
//   node scripts/lsp-sync.mjs           write src/agent/pi-lsp.json
//   node scripts/lsp-sync.mjs --check   verify only, exit 1 on drift
//
// Source: the installed `@narumitw/pi-lsp` package (pinned in settings.json).
// Override the path with PI_LSP_PKG=/path/to/pi-lsp.
//
// Overrides (the reason this file is not just a copy):
//   ruby-lsp  the Ruby language server installed here is `ruby-lsp`; the
//             built-in Ruby entry is `rubocop --lsp`, which is not on PATH and
//             cannot be — rubocop lives in each project's bundle. ruby-lsp
//             runs RuboCop from the project bundle itself when it is there, so
//             it replaces that entry instead of doubling it.
//
// Excluded built-ins are listed in EXCLUDE: a custom config makes every command
// "explicitly configured", so a missing binary is an error on every diagnostic
// call instead of being silently skipped. Adding `rubocop --lsp` back is a
// one-line change once a global rubocop exists.
// ─────────────────────────────────────────────────────────────────────────────

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const OUT = join(REPO, "src/agent/pi-lsp.json");

const PKG =
  process.env.PI_LSP_PKG ??
  join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi/agent"), "npm/node_modules/@narumitw/pi-lsp");

const RUBY_EXTENSIONS = [".rb", ".rake", ".gemspec", ".ru"];

const OVERRIDES = {
  "ruby-lsp": { command: ["ruby-lsp"], extensions: RUBY_EXTENSIONS },
};

/** Built-ins dropped because their command cannot run on this machine. */
const EXCLUDE = new Set(["rubocop"]);

/** Server-config keys pi-lsp's normalizeServer() accepts, in emission order. */
const OPTIONAL_KEYS = [
  "env",
  "initialization",
  "skipDirectories",
  "diagnosticsSettleMs",
  "pushDiagnosticsGraceMs",
  "pullDiagnosticsGraceMs",
];

/** Index just past the bracket that closes the one at `start`, string-aware. */
function matchBracket(text, start) {
  const open = text[start];
  const close = open === "[" ? "]" : "}";
  let depth = 0;
  let inString = false;
  let quote = "";
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) inString = false;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inString = true;
      quote = ch;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  throw new Error(`unbalanced ${open} starting at ${start}`);
}

/** The array literal assigned after `marker`, without the declaration part. */
function literalAfter(source, marker) {
  const at = source.indexOf(marker);
  if (at < 0) throw new Error(`${PKG}: marker not found: ${marker}`);
  const eq = source.indexOf("=", at + marker.length);
  if (eq < 0) throw new Error(`${PKG}: no assignment after ${marker}`);
  const bracket = source.indexOf("[", eq);
  if (bracket < 0) throw new Error(`${PKG}: no array literal after ${marker}`);
  return source.slice(bracket, matchBracket(source, bracket));
}

function readCatalog() {
  const file = join(PKG, "src/adapters.ts");
  if (!existsSync(file)) {
    throw new Error(
      `lsp-sync: ${file} not found. Install the pinned package first (\`pi list\`), ` +
        "or point PI_LSP_PKG at a checkout.",
    );
  }
  const source = readFileSync(file, "utf8");
  const biome = literalAfter(source, "const BIOME_EXTENSIONS");
  const catalog = literalAfter(source, "export const DEFAULT_SERVER_CONFIGS");

  // Both literals are pure data (strings, arrays, numbers); evaluate them
  // together so a spread like `...BIOME_EXTENSIONS` keeps working upstream.
  const servers = new Function(
    `const BIOME_EXTENSIONS = ${biome};\n` + `const DEFAULT_SERVER_CONFIGS = ${catalog};\n` + "return DEFAULT_SERVER_CONFIGS;",
  )();

  if (!Array.isArray(servers) || servers.length < 10) {
    throw new Error(`lsp-sync: parsed ${servers?.length ?? 0} servers from ${file} — refusing to write`);
  }
  return servers;
}

function entry(server) {
  const out = { command: server.command, extensions: server.extensions };
  for (const key of OPTIONAL_KEYS) {
    if (server[key] !== undefined) out[key] = server[key];
  }
  return out;
}

function build(defaults) {
  const seen = new Set();
  const servers = {};
  for (const server of defaults) {
    if (seen.has(server.name)) throw new Error(`lsp-sync: duplicate server name ${server.name}`);
    if (EXCLUDE.has(server.name)) continue;
    seen.add(server.name);
    servers[server.name] = entry(server);
  }
  for (const [name, override] of Object.entries(OVERRIDES)) {
    if (seen.has(name)) console.warn(`lsp-sync: override ${name} shadows a built-in of the same name`);
    servers[name] = { command: override.command, extensions: override.extensions };
  }
  return { servers };
}

const config = build(readCatalog());
const text = `${JSON.stringify(config, null, 2)}\n`;
const existing = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";

const names = Object.keys(config.servers);
const summary = `${names.length} servers (${Object.keys(OVERRIDES).length} override, ${EXCLUDE.size} excluded)`;

if (process.argv.includes("--check")) {
  if (existing !== text) {
    console.error(`lsp-sync: ${OUT} is out of date — run \`node scripts/lsp-sync.mjs\``);
    process.exit(1);
  }
  console.log(`lsp-sync: in sync — ${summary}`);
  process.exit(0);
}

if (existing === text) {
  console.log(`lsp-sync: no changes — ${summary}`);
} else {
  writeFileSync(OUT, text, "utf8");
  console.log(`lsp-sync: wrote ${OUT} — ${summary}`);
}
