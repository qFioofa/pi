#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// theme-sync — opencode themes → pi themes + PlantUML palette.
//
// Source of truth: ~/.config/opencode/themes/*.json (opencode theme format:
// `defs` + `theme.<role>.dark`). Everything below is derived, so a palette
// change is done once, in opencode, and re-synced here.
//
//   node scripts/theme-sync.mjs            sync all variants + palette
//   node scripts/theme-sync.mjs --check    verify only, exit 1 on drift
//   node scripts/theme-sync.mjs --theme yugen-ash --palette-theme yugen-ash
//
// Outputs:
//   src/agent/themes/<name>.json                pi theme (schema: theme.schema.json)
//   docs/panels/palette.puml                    PlantUML vars for docs/panels/theme.puml
//   src/agent/extensions/_shared/palette.ts     TUI palette (OC) for rail/chips/chat
//
// No network, no secrets, writes only inside the repo.
// ─────────────────────────────────────────────────────────────────────────────

import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from "node:fs";
import { basename, join, resolve, dirname } from "node:path";
import { homedir } from "node:os";

// ── py contract: exact key sets from schemas/theme.schema.json ──────────────
const COLOR_KEYS = [
  "accent", "border", "borderAccent", "borderMuted", "success", "error",
  "warning", "muted", "dim", "text", "thinkingText", "scrollbarTrack",
  "scrollbarThumb", "selectedBg", "searchMatchBg", "searchMatchText",
  "userMessageBg", "userMessageText", "customMessageBg", "customMessageText",
  "customMessageLabel", "toolPendingBg", "toolSuccessBg", "toolErrorBg",
  "toolTitle", "toolOutput", "mdHeading", "mdLink", "mdLinkUrl", "mdCode",
  "mdCodeBlock", "mdCodeBlockBorder", "mdQuote", "mdQuoteBorder", "mdHr",
  "mdListBullet", "toolDiffAdded", "toolDiffRemoved", "toolDiffContext",
  "syntaxComment", "syntaxKeyword", "syntaxFunction", "syntaxVariable",
  "syntaxString", "syntaxNumber", "syntaxType", "syntaxOperator",
  "syntaxPunctuation", "thinkingOff", "thinkingMinimal", "thinkingLow",
  "thinkingMedium", "thinkingHigh", "thinkingXhigh", "thinkingMax", "bashMode",
];
const COLOR_REQUIRED = COLOR_KEYS.filter((k) => k !== "thinkingMax");
const EXPORT_KEYS = ["pageBg", "cardBg", "infoBg"];
const TOP_KEYS = ["$schema", "name", "appearance", "vars", "colors", "export"];

// ── opencode role → pi role. Left side: pi `colors` key. ───────────────────
// `d.` = opencode defs name, `t.` = opencode theme role (dark branch).
// Semantic aliases emitted into `vars` on top of the raw opencode defs, so the
// theme reads like prose (`success: "green"`) and stays traceable to opencode.
const ALIASES = {
  bg: "color700",
  surface: "surface$",       // $ = derived extra, see EXTRAS
  surfaceAlt: "color600",
  overlay: "color500",
  muted: "color400",
  subtext: "color300",
  text: "color100",
  blue: "tide",
  green: "success",
  red: "error",
  yellow: "warning",
  diffAddBg: "diffBgAdd",
  diffRemoveBg: "diffBgRemove",
  customBg: "customBg$",
  searchBg: "searchBg$",
};

const ROLE_MAP = {
  accent: "d.primary",
  border: "d.color600",
  borderAccent: "t.borderActive",
  borderMuted: "d.color500",
  success: "t.success",
  error: "t.error",
  warning: "t.warning",
  muted: "d.color300",
  dim: "d.color400",
  text: "t.text",
  thinkingText: "d.color300",
  scrollbarTrack: "d.color500",
  // The thumb is the one scroll affordance left after the footer is gone, so it
  // carries the accent instead of the third grey step.
  scrollbarThumb: "d.primary",
  selectedBg: "d.color600", // pi needs a visible selection band; opencode has none
  searchMatchBg: "x.searchBg",
  searchMatchText: "t.text",
  userMessageBg: "x.surface",
  userMessageText: "t.text",
  customMessageBg: "x.customBg",
  customMessageText: "d.color300",
  customMessageLabel: "t.accent",
  toolPendingBg: "x.surface",
  toolSuccessBg: "t.diffAddedBg",
  toolErrorBg: "t.diffRemovedBg",
  toolTitle: "t.text",
  toolOutput: "d.color300",
  mdHeading: "t.markdownHeading",
  mdLink: "t.markdownLink",
  mdLinkUrl: "d.color400",
  mdCode: "t.markdownCode",
  mdCodeBlock: "t.markdownCodeBlock",
  mdCodeBlockBorder: "d.color400",
  mdQuote: "t.markdownBlockQuote",
  mdQuoteBorder: "d.color500",
  mdHr: "t.markdownHorizontalRule",
  mdListBullet: "t.markdownListItem",
  toolDiffAdded: "t.diffAdded",
  toolDiffRemoved: "t.diffRemoved",
  toolDiffContext: "t.diffContext",
  syntaxComment: "t.syntaxComment",
  syntaxKeyword: "t.syntaxKeyword",
  syntaxFunction: "t.syntaxFunction",
  syntaxVariable: "t.syntaxVariable",
  syntaxString: "t.syntaxString",
  syntaxNumber: "t.syntaxNumber",
  syntaxType: "t.syntaxType",
  syntaxOperator: "t.syntaxOperator",
  syntaxPunctuation: "t.syntaxPunctuation",
  thinkingOff: "d.color500",
  thinkingMinimal: "d.color400",
  thinkingLow: "t.info",
  thinkingMedium: "d.violet",
  thinkingHigh: "t.primary",
  thinkingXhigh: "d.coral",
  thinkingMax: "d.coral",
  bashMode: "d.seafoam",
};

// pi-only roles opencode has no exact equivalent for. Derived, not copied:
// surface = 33% toward color600 (panels need to lift off #151515)
// customBg / searchBg = 18% tint of violet / gold over the background
const EXTRAS = (v) => ({
  surface: mix(v.color700, v.color600, 0.33),
  customBg: mix(v.color700, v.violet, 0.18),
  searchBg: mix(v.color700, v.gold, 0.18),
});

// Card tint in diagrams: 12% of the status hue over the background.
const CARD_TINT = 0.12;

// Diagram statuses → opencode defs (line color) + derived fill.
const STATUS_MAP = {
  builtin: "success",
  pkg: "primary",
  cfg: "tide",
  custom: "violet",
  mcp: "seafoam",
  docs: "frost",
  opt: "color400",
  policy: "color300",
};

// ── helpers ────────────────────────────────────────────────────────────────
const hex = (s) => {
  const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(s ?? "");
  if (!m) throw new Error(`not a hex color: ${JSON.stringify(s)}`);
  const h = m[1];
  return h.length === 3 ? "#" + h.split("").map((c) => c + c).join("") : "#" + h.toUpperCase();
};
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const toHex = (a) => "#" + a.map((n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0")).join("").toUpperCase();
const mix = (a, b, t) => {
  const [x, y] = [rgb(hex(a)), rgb(hex(b))];
  return toHex(x.map((n, i) => n + (y[i] - n) * t));
};

function loadOpencode(file) {
  const raw = JSON.parse(readFileSync(file, "utf8"));
  const defs = raw.defs ?? {};
  const theme = raw.theme ?? {};
  // resolve dark branch → defs value (recursively, defs may reference defs)
  const resolveDef = (name, seen = new Set()) => {
    if (seen.has(name)) throw new Error(`circular def: ${name}`);
    seen.add(name);
    const v = defs[name];
    if (v === undefined) throw new Error(`${file}: missing def "${name}"`);
    return hex(v.startsWith("#") ? v : resolveDef(v, seen));
  };
  const dark = {};
  const derived = {};
  for (const [role, spec] of Object.entries(theme)) {
    const val = spec?.dark ?? spec;
    if (typeof val !== "string") continue;
    dark[role] = val.startsWith("#") ? hex(val) : resolveDef(val);
  }
  const allDefs = {};
  for (const name of Object.keys(defs)) allDefs[name] = resolveDef(name);
  const variations = { ...allDefs, ...derived, ...EXTRAS({ ...allDefs, ...derived }) };
  return { name: basename(file, ".json"), raw, defs: allDefs, dark, vars: variations };
}

function buildPiTheme(oc) {
  const v = oc.vars;

  // Aliases first, then raw opencode defs: the emitted theme reads as prose
  // ("success": "green") and every value stays traceable to the source.
  const vars = {};
  for (const [name, val] of Object.entries(v)) vars[name] = hex(val);
  const byHex = new Map();
  for (const [alias, target] of Object.entries(ALIASES)) {
    const src = target.endsWith("$") ? target.slice(0, -1) : target;
    if (v[src] === undefined) throw new Error(`${oc.name}: alias ${alias} → unknown ${src}`);
    const val = hex(v[src]);
    vars[alias] = target.endsWith("$") ? val : src;
    if (!byHex.has(val)) byHex.set(val, alias);
  }
  for (const [name, val] of Object.entries(v)) if (!byHex.has(val)) byHex.set(val, name);

  const colors = {};
  for (const [piKey, ref] of Object.entries(ROLE_MAP)) {
    const [kind, name] = ref.split(".");
    const raw = kind === "d" ? oc.defs[name] : kind === "t" ? oc.dark[name] : v[name];
    if (!raw) throw new Error(`${oc.name}: cannot resolve ${piKey} ← ${ref}`);
    const val = hex(raw);
    colors[piKey] = byHex.get(val) ?? val;
  }

  return {
    $schema: "https://pi.dev/schemas/theme.schema.json",
    name: oc.name,
    appearance: "dark",
    vars,
    colors,
    export: { pageBg: "bg", cardBg: "surface", infoBg: "surfaceAlt" },
  };
}

// ── pi-only variants ───────────────────────────────────────────────────────
// A variant reuses a base theme and bends one role for a pi-only need. `paper`
// gives the prompt panel its own warm tint: without it `userMessageBg` shares
// `surface` with pending tool boxes, and a turn reads as one grey stream.
const VARIANTS = [
  {
    name: "yugen-ash-paper",
    base: "yugen-ash",
    alias: "paper",
    role: "userMessageBg",
    tint: { from: "color700", toward: "rust", amount: 0.14 },
  },
];

function buildVariant(theme, oc, spec) {
  const variant = JSON.parse(JSON.stringify(theme));
  variant.name = spec.name;
  variant.vars[spec.alias] = mix(oc.vars[spec.tint.from], oc.vars[spec.tint.toward], spec.tint.amount);
  variant.colors[spec.role] = spec.alias;
  return variant;
}

// ── validation against the pi theme contract ───────────────────────────────
function validate(theme) {
  const errors = [];
  for (const k of Object.keys(theme)) if (!TOP_KEYS.includes(k)) errors.push(`unknown top-level key: ${k}`);
  if (!theme.name) errors.push("missing name");
  const vars = theme.vars ?? {};
  const known = new Set([...COLOR_KEYS]);
  for (const k of Object.keys(theme.colors ?? {})) if (!known.has(k)) errors.push(`unknown color key: ${k}`);
  for (const k of COLOR_REQUIRED) if (!(k in (theme.colors ?? {}))) errors.push(`missing required color: ${k}`);
  for (const [k, val] of Object.entries(theme.colors ?? {})) {
    if (typeof val === "string" && val.startsWith("#")) { try { hex(val); } catch { errors.push(`bad hex for ${k}: ${val}`); } }
    else if (typeof val === "string") { if (!(val in vars)) errors.push(`${k} → unknown var ${val}`); }
    else errors.push(`${k}: unsupported value`);
  }
  for (const k of Object.keys(theme.export ?? {})) if (!EXPORT_KEYS.includes(k)) errors.push(`unknown export key: ${k}`);
  return errors;
}

// ── PlantUML palette ───────────────────────────────────────────────────────
function buildPalette(oc, source) {
  const v = oc.vars;
  const L = [];
  L.push("' ═══════════════════════════════════════════════════════════════════");
  L.push(`' GENERATED by scripts/theme-sync.mjs — do not edit by hand.`);
  L.push(`' Source: ${source.startsWith(homedir()) ? "~" + source.slice(homedir().length) : source}`);
  L.push(`' Re-sync: node scripts/theme-sync.mjs --palette-theme ${oc.name}`);
  L.push("' ═══════════════════════════════════════════════════════════════════");
  L.push("");
  L.push("' ── opencode defs (resolved) ──────────────────────────────────────");
  for (const [name, val] of Object.entries(v)) L.push(`!$${name} = "${val}"`);
  L.push("");
  L.push("' ── семантические алиасы (те же имена, что в pi-теме) ─────────────");
  for (const [alias, target] of Object.entries(ALIASES)) {
    const src = target.endsWith("$") ? target.slice(0, -1) : target;
    L.push(`!$${alias} = "${hex(v[src])}"`);
  }
  L.push("");
  L.push(`' ── статусы карточек: линия = цвет opencode, заливка = ${Math.round(CARD_TINT * 100)}% поверх фона ─`);
  for (const [status, def] of Object.entries(STATUS_MAP)) {
    const line = v[def];
    const fill = mix(v.color700, line, CARD_TINT);
    L.push(`!$st_${status}_line = "${line}"`);
    L.push(`!$st_${status}_fill = "${fill}"`);
  }
  L.push("");
  return L.join("\n");
}

// ── TUI palette module ─────────────────────────────────────────────────────
// The rail, the mode chips, the overlay frames and the chat glyphs used to carry
// their own copy of the opencode dark palette, which drifted from the theme that
// the same screen renders (two accents, two greens). This module is the bridge:
// every entry resolves to the hex the pi theme above ends up with.
const OC_KEYS = [
  ["accent", "accent"],
  ["blue", "blue"],
  ["cyan", "seafoam"],
  ["green", "success"],
  ["yellow", "warning"],
  ["red", "error"],
  ["violet", "violet"],
  ["gold", "gold"],
  ["coral", "coral"],
  ["seafoam", "seafoam"],
  ["text", "text"],
  ["muted", "muted"],
  ["dim", "dim"],
  ["border", "overlay"],
];

function buildPaletteModule(theme, source) {
  const vars = theme.vars;
  const colors = theme.colors;
  // `vars` mixes hexes with prose aliases (`muted: "color400"`), so follow the
  // chain until a literal hex appears.
  const resolveToken = (token, seen = new Set()) => {
    if (typeof token !== "string" || token === "") throw new Error(`${source}: bad palette token`);
    if (token.startsWith("#")) return hex(token);
    if (seen.has(token)) throw new Error(`${source}: circular palette token ${token}`);
    seen.add(token);
    const value = token in vars ? vars[token] : colors[token];
    if (value === undefined) throw new Error(`${source}: cannot resolve palette token ${token}`);
    return resolveToken(value, seen);
  };
  const L = [];
  L.push("/**");
  L.push(" * GENERATED by scripts/theme-sync.mjs — do not edit by hand.");
  L.push(
    ` * Source: ${source.startsWith(homedir()) ? "~" + source.slice(homedir().length) : source}`,
  );
  L.push(" * Re-sync: node scripts/theme-sync.mjs");
  L.push(" *");
  L.push(" * The one palette the TUI shares: rail rows, mode chips, overlay frames and");
  L.push(" * chat glyphs read these hexes, and they are the colors the active pi theme");
  L.push(" * resolves, so a mode chip and a `success` dot cannot drift apart.");
  L.push(" */");
  L.push("export const OC = {");
  for (const [key, token] of OC_KEYS) {
    L.push(`  ${key}: "${resolveToken(colors[token] ?? token)}",`);
  }
  L.push("} as const;");
  L.push("");
  L.push("export type OcColor = keyof typeof OC;");
  L.push("");
  return L.join("\n");
}

// ── main ───────────────────────────────────────────────────────────────────
function main() {
  const args = process.argv.slice(2);
  const arg = (flag, dflt) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : dflt;
  };
  const check = args.includes("--check");
  const src = resolve(arg("--src", join(homedir(), ".config/opencode/themes")));
  const outThemes = resolve(arg("--out-themes", "src/agent/themes"));
  const outPalette = resolve(arg("--out-palette", "docs/panels/palette.puml"));
  const outPaletteTs = resolve(
    arg("--out-palette-ts", "src/agent/extensions/_shared/palette.ts"),
  );
  const only = arg("--theme", null);
  const paletteTheme = arg("--palette-theme", "yugen-ash");

  if (!existsSync(src)) {
    console.error(`no opencode themes at ${src}`);
    process.exit(2);
  }

  const files = readdirSync(src).filter((f) => f.endsWith(".json"));
  const picked = only ? files.filter((f) => basename(f, ".json") === only) : files;
  if (!picked.length) {
    console.error(`no theme matched --theme ${only}`);
    process.exit(2);
  }

  let failed = 0;
  const written = [];

  const emit = (theme, label) => {
    const errors = validate(theme);
    if (errors.length) {
      failed++;
      console.error(`✗ ${label}: ${errors.join("; ")}`);
      return;
    }
    const json = JSON.stringify(theme, null, 2) + "\n";
    const out = join(outThemes, `${theme.name}.json`);
    if (check) {
      const cur = existsSync(out) ? readFileSync(out, "utf8") : "";
      const same = cur === json;
      console.log(`${same ? "✓" : "≠"} ${theme.name}${same ? "" : "  (drift)"}`);
      if (!same) failed++;
    } else {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, json);
      written.push(out);
      console.log(`✓ ${theme.name} → ${out}`);
    }
  };

  for (const f of picked) {
    const path = join(src, f);
    const oc = loadOpencode(path);
    const theme = buildPiTheme(oc);
    emit(theme, oc.name);
    for (const spec of VARIANTS) {
      if (spec.base !== oc.name) continue;
      emit(buildVariant(theme, oc, spec), spec.name);
    }
  }

  const emitGenerated = (label, out, content) => {
    if (check) {
      const cur = existsSync(out) ? readFileSync(out, "utf8") : "";
      const same = cur === content;
      console.log(`${same ? "✓" : "≠"} ${label}${same ? "" : "  (drift)"}`);
      if (!same) failed++;
    } else {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, content);
      written.push(out);
      console.log(`✓ ${label} → ${out}`);
    }
  };

  const paletteFile = join(src, `${paletteTheme}.json`);
  if (existsSync(paletteFile)) {
    const paletteOc = loadOpencode(paletteFile);
    const puml = buildPalette(paletteOc, paletteFile);
    emitGenerated(`palette (${paletteTheme})`, outPalette, puml);
    const module = buildPaletteModule(buildPiTheme(paletteOc), paletteFile);
    emitGenerated(`palette module (${paletteTheme})`, outPaletteTs, module);
  } else if (only) {
    console.error(`✗ palette theme ${paletteTheme} not found in ${src}`);
    failed++;
  }

  if (check) {
    console.log(failed ? `\n${failed} file(s) out of sync` : "\nall in sync");
  } else {
    console.log(`\n${written.length} file(s) written`);
    console.log("next: plantuml -checkonly docs/board-categories.puml && cd docs && ./render.sh");
  }
  process.exit(failed ? 1 : 0);
}

main();
