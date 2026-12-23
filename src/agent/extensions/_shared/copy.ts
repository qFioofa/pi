/**
 * Copy targets and the small in-chat "copy" buttons.
 *
 * Two problems are solved in one place:
 *
 *   - The transcript is rendered Markdown, and the rendered lines carry UI
 *     chrome (role tags, quote spines, fence frames). Dragging over a message
 *     should not copy that chrome. A button next to an element copies the clean
 *     source instead: inline code, a fenced block, or a whole message.
 *   - The buttons live inside rendered content, so a click needs a stable
 *     target. A zero-width APC marker (`ESC _ pi:cp:<id> BEL`) is emitted right
 *     before the glyph; the terminal ignores it and `visibleWidth` counts it as
 *     zero, while the mouse handler can read the id from the raw scroll lines
 *     and copy the registered source. Output strips the marker and leaves only
 *     the visible glyph.
 *
 * Each extension is loaded through its own module graph, so registries and
 * patch flags live on `globalThis` / prototype symbols, never in module-level
 * variables.
 */
import { createHash } from "node:crypto";
import { Markdown, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { glyph } from "./glyphs.ts";

export type CopyKind = "message" | "code" | "inline";

export const COPY_GLYPH = glyph("⧉") || glyph("⎘") || "c";
export const COPY_MARKER_PREFIX = "\x1b_pi:cp:";
const COPY_MARKER_RE = /\x1b_pi:cp:([A-Za-z0-9_-]+)\x07/g;
const COPY_TOKEN_RE = /\x1b_pi:cp:([A-Za-z0-9_-]+)\x07/g;

interface RegistryEntry {
  text: string;
  kind: CopyKind;
}

interface CopyRegistry {
  entries: Map<string, RegistryEntry>;
  skippedInline: Set<string>;
}

const REGISTRY_KEY = Symbol.for("pi.copy.registry");

function registry(): CopyRegistry {
  const host = globalThis as unknown as Record<symbol, CopyRegistry | undefined>;
  host[REGISTRY_KEY] ??= { entries: new Map(), skippedInline: new Set() };
  return host[REGISTRY_KEY] as CopyRegistry;
}

function idFor(kind: CopyKind, text: string): string {
  return createHash("sha1").update(`${kind}\0${text}`).digest("base64url").slice(0, 16);
}

/** Register a source string and return its stable id. */
export function rememberCopyText(text: string, kind: CopyKind): string {
  const id = idFor(kind, text);
  const store = registry().entries;
  if (store.size > 8192) {
    for (const key of store.keys()) {
      store.delete(key);
      if (store.size <= 4096) break;
    }
  }
  store.set(id, { text, kind });
  return id;
}

const INLINE_PREFIX = "i_";
const CODE_ID = "_code";

export function copyEntry(id: string): RegistryEntry | undefined {
  if (id === CODE_ID) return { text: "", kind: "code" };
  if (id.startsWith(INLINE_PREFIX)) {
    try {
      return {
        text: Buffer.from(id.slice(INLINE_PREFIX.length), "base64url").toString("utf8"),
        kind: "inline",
      };
    } catch {
      return undefined;
    }
  }
  return registry().entries.get(id);
}

/** Marker + visible copy glyph for one element. */
export function copyToken(text: string, kind: CopyKind): string {
  // Inline code is short: carrying it in the zero-width marker keeps the
  // registry free of per-token streaming states. Fenced code is extracted
  // from the rendered lines when its button is clicked, for the same reason.
  if (kind === "inline") {
    const payload = Buffer.from(text, "utf8").toString("base64url");
    return `${COPY_MARKER_PREFIX}${INLINE_PREFIX}${payload}\x07${COPY_GLYPH}`;
  }
  if (kind === "code") {
    return `${COPY_MARKER_PREFIX}${CODE_ID}\x07${COPY_GLYPH}`;
  }
  const id = rememberCopyText(text, kind);
  return `${COPY_MARKER_PREFIX}${id}\x07${COPY_GLYPH}`;
}

/** Recover a rendered code block's source (without frame or indentation). */
export function extractCodeFromLines(lines: readonly string[], openingRow: number): string {
  const opening = stripTerminalSequences(lines[openingRow] ?? "");
  const lead = /^ */.exec(opening)?.[0].length ?? 0;
  const out: string[] = [];
  for (let row = openingRow + 1; row < lines.length; row += 1) {
    const plain = stripTerminalSequences(lines[row] ?? "");
    if (/^\s*─+\s*$/.test(plain)) break;
    const cut = Math.min(lead + 2, plain.length);
    out.push(plain.slice(cut).replace(/\s+$/, ""));
  }
  return out.join("\n");
}

/**
 * Tags that are already inline code (the user header) must not get a second
 * button from the generic inline-code wrapper.
 */
export function skipInlineCopy(text: string): void {
  registry().skippedInline.add(text);
}

export function isInlineCopySkipped(text: string): boolean {
  return registry().skippedInline.has(text);
}

/** Remove the invisible APC marker, keeping the visible glyph. */
export function stripCopyMarkers(text: string): string {
  return text.replace(COPY_MARKER_RE, "");
}

/** Strip a whole injected ` marker+glyph` suffix (buttons never belong in copied text). */
export function stripCopyTokens(text: string): string {
  const escaped = COPY_GLYPH.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const withGlyph = new RegExp(` ?\\x1b_pi:cp:[A-Za-z0-9_-]+\\x07${escaped}`, "g");
  return text.replace(withGlyph, "").replace(COPY_TOKEN_RE, "");
}

export interface CopyButton {
  /** Visible column of the glyph in the rendered line. */
  col: number;
  width: number;
  id: string;
  entry: RegistryEntry | undefined;
}

/** Find every injected copy button in a raw rendered line. */
export function parseCopyButtons(rawLine: string): CopyButton[] {
  const found: CopyButton[] = [];
  const re = new RegExp(COPY_MARKER_RE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = re.exec(rawLine))) {
    const after = match.index + match[0].length;
    if (!rawLine.startsWith(COPY_GLYPH, after)) continue;
    const col = visibleWidth(rawLine.slice(0, after));
    const id = match[1] ?? "";
    found.push({
      col,
      width: visibleWidth(COPY_GLYPH),
      id,
      entry: copyEntry(id),
    });
  }
  return found;
}

/* ----------------------------------------------------------- elements list */

export interface CopyElement {
  id: string;
  kind: CopyKind;
  /** Short role/type label, e.g. `message · you · turn 01`, `code · ts`. */
  label: string;
  preview: string;
  text: string;
  role?: "user" | "assistant";
  lang?: string;
}

function firstLine(text: string, max = 64): string {
  const line = text.split("\n").find((candidate) => candidate.trim() !== "") ?? "";
  const flat = line.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => (part as { type?: string })?.type === "text")
    .map((part) => String((part as { text?: unknown }).text ?? ""))
    .join("\n\n")
    .trim();
}

interface ParsedBits {
  code: Array<{ lang: string; text: string }>;
  inline: string[];
}

/**
 * Split a message into fenced blocks and inline code. Fences are consumed
 * first so backticks inside code do not turn into inline targets; repeated
 * inline snippets collapse inside one message.
 */
export function parseCopyBits(markdown: string): ParsedBits {
  const code: Array<{ lang: string; text: string }> = [];
  const inline: string[] = [];
  const seen = new Set<string>();
  const lines = markdown.split("\n");
  let fence: string | null = null;
  let lang = "";
  let block: string[] = [];

  for (const line of lines) {
    if (fence === null) {
      const open = /^\s*(```+|~~~+)\s*([^\s`]*)\s*$/.exec(line);
      if (open?.[1]) {
        fence = open[1];
        lang = open[2] ?? "";
        block = [];
        continue;
      }
      const re = /`([^`\n]+)`/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(line))) {
        const value = match[1] ?? "";
        if (!value.trim()) continue;
        if (seen.has(value)) continue;
        seen.add(value);
        inline.push(value);
      }
    } else {
      if (new RegExp(`^\\s*${fence}`).test(line)) {
        const text = block.join("\n").replace(/\n+$/, "");
        if (text.trim()) code.push({ lang, text });
        fence = null;
        lang = "";
        block = [];
        continue;
      }
      block.push(line);
    }
  }
  return { code, inline };
}

interface BranchEntry {
  type?: string;
  message?: { role?: string; content?: unknown };
}

/**
 * Copy elements of the active branch, newest message group first so the
 * picker's auto-selected first row is the most recent thing.
 */
export function collectCopyElements(branch: readonly unknown[]): CopyElement[] {
  const groups: Array<{ head: CopyElement; bits: CopyElement[] }> = [];
  let turn = 0;
  let index = 0;

  for (const raw of branch) {
    const entry = raw as BranchEntry;
    if (entry?.type !== "message" || !entry.message) continue;
    const role = entry.message.role;
    if (role !== "user" && role !== "assistant") continue;
    if (role === "user") turn += 1;
    const text = contentText(entry.message.content);
    if (!text) continue;
    index += 1;

    const who = role === "user" ? "you" : "agent";
    const head: CopyElement = {
      id: `message-${index}`,
      kind: "message",
      label: `message · ${who}${turn > 0 ? ` · turn ${String(turn).padStart(2, "0")}` : ""}`,
      preview: firstLine(text),
      text,
      role,
    };

    const { code, inline } = parseCopyBits(text);
    const bits: CopyElement[] = [];
    code.forEach((block, blockIndex) => {
      const lang = block.lang.trim();
      bits.push({
        id: `code-${index}-${blockIndex}`,
        kind: "code",
        label: `code${lang ? ` · ${lang}` : ""} · ${block.text.split("\n").length} lines`,
        preview: firstLine(block.text),
        text: block.text,
        lang: lang || undefined,
      });
    });
    inline.forEach((snippet, snippetIndex) => {
      bits.push({
        id: `inline-${index}-${snippetIndex}`,
        kind: "inline",
        label: "inline",
        preview: firstLine(snippet),
        text: snippet,
      });
    });
    groups.push({ head, bits });
  }

  const result: CopyElement[] = [];
  for (const group of [...groups].reverse()) {
    result.push(group.head, ...group.bits);
  }
  return result;
}

const INLINE_INSTALLED = Symbol.for("qfioofa.copy.inline-buttons");

interface MarkdownRenderLike {
  render(width: number): readonly string[];
  theme?: { code?: (text: string) => string };
  options?: { transform?: unknown };
}

/**
 * Add the copy button right after inline code in chat messages. Restricted to
 * Markdown instances that carry a transformer (`options.transform`), so the
 * `/messages` preview and login text stay bare. Fenced blocks get their button
 * from the hairline-fence patch in `_shared/markdown.ts`.
 */
export function installInlineCopyButtons(): void {
  const proto = Markdown.prototype as unknown as {
    render: (width: number) => readonly string[];
    [INLINE_INSTALLED]?: boolean;
  };
  if (proto[INLINE_INSTALLED]) return;
  proto[INLINE_INSTALLED] = true;
  const original = proto.render;
  proto.render = function patched(this: MarkdownRenderLike, width: number): readonly string[] {
    const theme = this.theme;
    const enabled = Boolean(this.options?.transform) && typeof theme?.code === "function";
    if (!enabled || !theme?.code) return original.call(this as unknown as Markdown, width);
    const code = theme.code;
    theme.code = function withCopy(text: string): string {
      const styled = code.call(theme, text);
      if (isInlineCopySkipped(text)) return styled;
      return `${styled} ${copyToken(text, "inline")}`;
    };
    try {
      return original.call(this as unknown as Markdown, width);
    } finally {
      theme.code = code;
    }
  };
}
