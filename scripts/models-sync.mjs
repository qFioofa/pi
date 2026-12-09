#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// models-sync — opencode model catalog → pi models.json
//
// opencode declares its OmniRoute models one by one in
// `~/.config/opencode/opencode.jsonc`; the pi config used to keep only eight
// `auto/*` aliases, so every explicit model an opencode agent pinned
// (`glm-5.2-high`, `qwen3.7-max-high`, …) was unreachable here. This script
// derives the pi catalog from that same source, so the two configs cannot drift:
//
//   opencode.jsonc `provider.omniroute.models`  →  the id set
//   OmniRoute `/v1/models`                      →  context window, max output,
//                                                  reasoning capability
//
//   node scripts/models-sync.mjs            write src/agent/models.json
//   node scripts/models-sync.mjs --check    verify only, exit 1 on drift
//   node scripts/models-sync.mjs --offline  no network: keep on-disk values,
//                                           fall back to defaults for new ids
//
// The eight `auto/*` aliases are the entries this config actually uses; their
// values are preserved verbatim from the existing file so a sync never silently
// resizes the window that `pi-compact` and the ctx ramp are tuned against.
//
// No secrets are read or written: the API key stays the literal `not-needed`
// the local OmniRoute expects.
// ─────────────────────────────────────────────────────────────────────────────

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const OUT = join(REPO, "src/agent/models.json");
const OPENCODE = process.env.OPENCODE_CONFIG ?? join(homedir(), ".config/opencode/opencode.jsonc");

/** Aliases this config routes to; never regenerated from the network. */
const PRESERVE = [
  "auto/best-coding",
  "auto/best-reasoning",
  "auto/best-fast",
  "auto/best-free",
  "auto/deepseek",
  "auto/qwen",
  "auto/kimi",
  "auto/glm",
];

/** Unknown-model defaults: conservative, so an unlisted model compacts early. */
const FALLBACK = { contextWindow: 200_000, maxTokens: 32_768, reasoning: true };

// ── JSONC: comments and trailing commas, outside strings only ───────────────
function stripJsonc(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /[\s]/.test(text[j])) j++;
      if (text[j] === "}" || text[j] === "]") continue;
    }
    out += ch;
  }
  return out;
}

function readOpencode() {
  const raw = readFileSync(OPENCODE, "utf8");
  const config = JSON.parse(stripJsonc(raw));
  const provider = config.provider?.omniroute;
  if (!provider) throw new Error(`${OPENCODE}: no provider.omniroute`);
  const ids = Object.keys(provider.models ?? {});
  return {
    ids,
    names: Object.fromEntries(ids.map((id) => [id, provider.models[id]?.name ?? id])),
    baseURL: provider.options?.baseURL ?? "http://localhost:20128/v1",
    apiKey: provider.options?.apiKey ?? "not-needed",
  };
}

function readCurrent() {
  if (!existsSync(OUT)) return null;
  try {
    return JSON.parse(readFileSync(OUT, "utf8"));
  } catch {
    return null;
  }
}

/** id → { contextWindow, maxTokens, reasoning } from the live gateway. */
async function fetchLive(baseURL) {
  const url = `${baseURL.replace(/\/$/, "")}/models`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    const live = new Map();
    for (const model of body.data ?? []) {
      const contextWindow = Number(model.context_length ?? model.max_input_tokens ?? 0);
      const maxTokens = Number(model.max_output_tokens ?? 0);
      live.set(model.id, {
        contextWindow: contextWindow > 0 ? contextWindow : undefined,
        maxTokens: maxTokens > 0 && maxTokens <= 1_048_576 ? maxTokens : undefined,
        reasoning: model.capabilities ? model.capabilities.reasoning === true : undefined,
      });
    }
    return live;
  } finally {
    clearTimeout(timer);
  }
}

function build({ opencode, current, live }) {
  const kept = new Map((current?.providers?.omniroute?.models ?? []).map((m) => [m.id, m]));
  const declared = opencode.ids;
  // A model the config declares but the gateway does not serve would be a
  // selectable entry that 404s on the first turn. Drop it — but only when the
  // gateway answered, so an offline sync never deletes the catalog.
  const ids = [...new Set([...PRESERVE, ...declared])].filter(
    (id) => PRESERVE.includes(id) || live == null || live.has(id),
  );
  const absent = live == null ? [] : declared.filter((id) => !live.has(id));

  const models = ids.map((id) => {
    if (kept.has(id)) return kept.get(id); // preserve hand-tuned entries
    const known = live?.get(id);
    const contextWindow = known?.contextWindow ?? FALLBACK.contextWindow;
    const maxTokens = Math.min(known?.maxTokens ?? FALLBACK.maxTokens, contextWindow);
    return {
      id,
      name: opencode.names[id] ?? id,
      reasoning: known?.reasoning ?? FALLBACK.reasoning,
      contextWindow,
      maxTokens,
    };
  });

  return {
    $schema: "https://pi.dev/schemas/models.schema.json",
    providers: {
      omniroute: {
        name: "OmniRoute",
        baseUrl: opencode.baseURL,
        api: "openai-completions",
        apiKey: opencode.apiKey,
        models,
      },
    },
    __absent: absent,
  };
}

const args = new Set(process.argv.slice(2));
const offline = args.has("--offline");
const check = args.has("--check");

const opencode = readOpencode();
const current = readCurrent();

let live = null;
if (!offline) {
  try {
    live = await fetchLive(opencode.baseURL);
  } catch (error) {
    console.warn(`models-sync: gateway unreachable (${error.message}); keeping on-disk values`);
  }
}

const next = build({ opencode, current, live });
const absent = next.__absent;
delete next.__absent;
const text = `${JSON.stringify(next, null, 2)}\n`;
const existing = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";

const counts = `${next.providers.omniroute.models.length} models (${PRESERVE.length} preserved aliases)`;
if (absent.length > 0) {
  console.warn(
    `models-sync: ${absent.length} id(s) in opencode.jsonc are not served by the gateway, skipped:\n  ${absent.join("\n  ")}`,
  );
}
if (check) {
  if (existing !== text) {
    console.error(`models-sync: ${OUT} is out of date — run \`node scripts/models-sync.mjs\``);
    process.exit(1);
  }
  console.log(`models-sync: in sync — ${counts}`);
  process.exit(0);
}

if (existing === text) {
  console.log(`models-sync: no changes — ${counts}`);
} else {
  writeFileSync(OUT, text, "utf8");
  console.log(`models-sync: wrote ${OUT} — ${counts}`);
}
