/**
 * Markdown presentation for the transcript.
 *
 * Pi core decides two things about Markdown that read as "raw source" in a
 * chat: a fenced code block is drawn with literal ``` borders
 * (`markdown.js`, `case "code"`), and headings deeper than h2 keep their `### `
 * prefix. Neither is reachable through a Markdown transformer — the fences are
 * added after parsing — so this module does two small things:
 *
 *   demoteHeadings()       h3–h6 → h2, which Pi renders as styled text with no
 *                          leading hashes. Runs in the transformer chain,
 *                          skips fenced code and understands `>` prefixes.
 *   installHairlineFences() patches `Markdown.prototype.render` once, swapping
 *                          a border line of ``` for `── lang ──────`. Pi maps
 *                          `@earendil-works/pi-tui` to its own copy, so the
 *                          extension and core share the class being patched.
 *                          The patch keeps the theme's `codeBlockBorder` color
 *                          and fills exactly the content width. The opening
 *                          frame also carries a copy button whose APC marker
 *                          points at the block's source.
 *
 * The patch is the only way to change fence glyphs, so it is deliberately
 * narrow: it only rewrites lines whose visible text is a bare fence, returns
 * the original array when nothing matched, and is idempotent per process.
 */
import { Markdown, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { copyToken } from "./copy.ts";

const INSTALLED = Symbol.for("qfioofa.chat.hairline-fences");

/** Visible width of a string that may already carry ANSI styling. */
function plainWidth(text: string): number {
  return visibleWidth(stripTerminalSequences(text));
}

/**
 * `### Heading` → `## Heading`. Fenced code is left byte-for-byte intact, and a
 * quoted heading (`> ### note`) keeps its quote marker so it still renders
 * inside the work block's spine.
 */
export function demoteHeadings(markdown: string): string {
  if (!/^[ \t>]*#{3,6}[ \t]+\S/m.test(markdown)) return markdown;

  const out: string[] = [];
  let fence: string | null = null;

  for (const line of markdown.split("\n")) {
    if (fence) {
      out.push(line);
      if (new RegExp(`^\\s*${fence}`).test(line)) fence = null;
      continue;
    }

    const open = /^\s*(```|~~~)/.exec(line);
    if (open?.[1]) {
      fence = open[1];
      out.push(line);
      continue;
    }

    const heading = /^([ \t]*(?:>[ \t]*)*)(#{3,6})(?!#)([ \t]+\S.*)?$/.exec(line);
    if (heading) {
      out.push(`${heading[1] ?? ""}##${heading[3] ?? ""}`);
      continue;
    }

    out.push(line);
  }

  return out.join("\n");
}

interface MarkdownThemeLike {
  codeBlockBorder?: (text: string) => string;
}

interface MarkdownInternals {
  theme?: MarkdownThemeLike;
}

/** Index in `line` of the visible character at `target`, skipping escapes. */
function rawIndexAt(line: string, target: number): number {
  let visible = 0;
  let index = 0;
  while (index < line.length) {
    if (line[index] === "\x1b") {
      const escape = /^\x1b\[[0-9;]*m/.exec(line.slice(index));
      if (escape) {
        index += escape[0].length;
        continue;
      }
    }
    if (visible === target) return index;
    visible += 1;
    index += 1;
  }
  return line.length;
}

function frameLine(line: string, indent: string, frame: string): string {
  // Keep the escapes that opened the line (a panel background, the border
  // foreground) and the reset that closed it, so the frame sits in the same
  // tint as the fence it replaces.
  const prefix = line.slice(0, rawIndexAt(line, indent.length));
  const tail = /(?:\x1b\[[0-9;]*m)+$/.exec(line)?.[0] ?? "";
  return `${prefix}${frame}\x1b[0m${tail}`;
}

/**
 * Draw code blocks as a labeled hairline frame instead of literal ``` fences:
 *
 *   ── ts ────────────────────────────── ⧉
 *     const answer = 42;
 *   ────────────────────────────────────
 *
 * Called once from the extension factory; a second call is a no-op.
 */
export function installHairlineFences(): void {
  const proto = Markdown.prototype as unknown as {
    render: (width: number) => readonly string[];
    [INSTALLED]?: boolean;
  };
  if (proto[INSTALLED]) return;

  const original = proto.render;
  proto.render = function patched(this: MarkdownInternals, _width: number): readonly string[] {
    const lines = original.call(this as unknown as Markdown, _width);
    if (!this.theme?.codeBlockBorder || lines.length === 0) return lines;

    let changed = false;
    let inFence = false;
    const next: string[] = [];

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      // Only the visible text decides what a line is; the raw line keeps the
      // wrapper's escapes, so a hairline inside a tinted panel keeps its
      // background and foreground without re-deriving them here.
      const visible = stripTerminalSequences(line);
      const fence = /^( *)(`{3,}|~{3,})(.*?)( *)$/.exec(visible);
      if (!fence) {
        next.push(line);
        continue;
      }
      changed = true;

      const indent = fence[1] ?? "";
      const lang = (fence[3] ?? "").trim();
      const fill = Math.max(1, visible.length - indent.length);

      if (!inFence) {
        inFence = true;
        const button = copyToken("", "code");
        const head = lang === "" ? "" : `── ${lang} `;
        const suffix = ` ${button}`;
        const suffixWidth = plainWidth(suffix);
        const frame =
          fill >= plainWidth(head) + suffixWidth + 1
            ? `${head}${"─".repeat(fill - plainWidth(head) - suffixWidth)}${suffix}`
            : `${head}${"─".repeat(Math.max(0, fill - plainWidth(head)))}`;
        next.push(frameLine(line, indent, frame));
        continue;
      }

      inFence = false;
      const frame = "─".repeat(fill);
      next.push(frameLine(line, indent, frame));
    }

    return changed ? next : lines;
  };
  proto[INSTALLED] = true;
}
