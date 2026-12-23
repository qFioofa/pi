/**
 * pi-copy — clean copy for transcript elements.
 *
 * Mouse selection in the transcript is isolated to the chat column (the
 * project pill used to make every drag a whole-screen selection). On top of
 * that, every inline code span, fenced block and message tag carries a small
 * `⧉` button: clicking it copies the clean source, auto-selects the element
 * and flashes `Copied!`.
 *
 * The same targets are available from a picker (`alt+y`, `<leader>y c`,
 * `/copy-el`): newest message first, then its code blocks and inline code,
 * with the first row auto-selected. `tab` cycles all / message / code /
 * inline, `j`/`k` move, enter or a click copies.
 */
import { copyToClipboard, type ExtensionAPI, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { COPY_GLYPH, collectCopyElements, installInlineCopyButtons, type CopyElement, type CopyKind } from "../_shared/copy.ts";
import { installSelectionIsolation } from "../_shared/selection.ts";
import { G, accent, tag } from "../_shared/glyphs.ts";
import { cardLines } from "../_shared/overlay.ts";
import { registerLeader } from "../_shared/leader.ts";
import { oc } from "../_shared/opencode.ts";

const FILTERS = ["all", "message", "code", "inline"] as const;
type Filter = (typeof FILTERS)[number];

function filterLabel(items: CopyElement[]): string {
  const count = (kind: Filter): number =>
    kind === "all" ? items.length : items.filter((item) => item.kind === (kind as CopyKind)).length;
  return FILTERS.map((kind) => `${kind} ${count(kind)}`).join(" · ");
}

function padLine(value: string, width: number): string {
  const clipped = truncateToWidth(value, width, "…", true);
  return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

function elementRow(
  theme: Theme,
  item: CopyElement,
  index: number,
  width: number,
  selected: boolean,
): string {
  const marker = selected ? G.marker || ">" : " ";
  const number = String(index + 1).padStart(3, " ");
  const head = `${marker} ${number} ${COPY_GLYPH} ${item.label} `;
  const preview = truncateToWidth(item.preview, Math.max(4, width - visibleWidth(head)), "…", true);
  const plain = padLine(`${head}${preview}`, width);
  if (selected) return accent(theme, plain);
  const styledHead = `${marker} ${theme.fg("dim", number)} ${theme.style(COPY_GLYPH, { fg: oc("accent"), bold: true })} ${theme.fg("muted", item.label)} `;
  return `${styledHead}${theme.fg("text", preview)}`;
}

function elementsOf(ctx: ExtensionContext): CopyElement[] {
  const branch =
    (ctx.sessionManager as { getBranch?: () => unknown[] }).getBranch?.() ?? [];
  return collectCopyElements(branch);
}

async function copyElement(tui: unknown, item: CopyElement): Promise<boolean> {
  try {
    await copyToClipboard(item.text);
    (tui as { flash?: (message: string) => void } | undefined)?.flash?.("Copied!");
    return true;
  } catch {
    return false;
  }
}

export async function openCopyPicker(ctx: ExtensionContext): Promise<void> {
  if (!ctx.hasUI || ctx.mode !== "tui") {
    ctx.ui.notify("copy-el needs TUI mode", "info");
    return;
  }
  const all = elementsOf(ctx);
  if (all.length === 0) {
    ctx.ui.notify("copy-el: nothing to copy yet", "info");
    return;
  }

  await ctx.ui.custom<void>(
    (tui, theme, _keybindings, done) => {
      let filter: Filter = "all";
      let cursor = 0;
      let cachedWidth: number | undefined;
      let cachedLines: string[] | undefined;
      let bodyOffset = 4;
      let visibleItems = 0;
      let windowStart = 0;

      const invalidate = () => {
        cachedWidth = undefined;
        cachedLines = undefined;
      };

      const rows = (): CopyElement[] =>
        filter === "all" ? all : all.filter((item) => item.kind === filter);

      const clampCursor = (list: CopyElement[]): void => {
        cursor = Math.min(Math.max(cursor, 0), Math.max(0, list.length - 1));
      };

      const move = (delta: number): void => {
        const list = rows();
        cursor += delta;
        clampCursor(list);
        invalidate();
        tui.requestRender();
      };

      const cycleFilter = (): void => {
        const current = rows()[cursor];
        filter = FILTERS[(FILTERS.indexOf(filter) + 1) % FILTERS.length] ?? "all";
        const list = rows();
        const index = current ? list.indexOf(current) : -1;
        cursor = index >= 0 ? index : 0;
        clampCursor(list);
        invalidate();
        tui.requestRender();
      };

      const finish = (item: CopyElement): void => {
        void copyElement(tui, item).then((ok) => {
          if (!ok) ctx.ui.notify("copy-el: clipboard write failed", "error");
          done();
        });
      };

      const render = (width: number): string[] => {
        if (cachedLines && cachedWidth === width) return cachedLines;
        const list = rows();
        clampCursor(list);
        const termRows = tui.terminal?.rows ?? 24;
        const maxRows = Math.max(4, Math.min(18, Math.floor(termRows * 0.7) - 7));
        windowStart = Math.max(
          0,
          Math.min(cursor - Math.floor(maxRows / 2), Math.max(0, list.length - maxRows)),
        );
        visibleItems = Math.min(maxRows, list.length);

        const countFor = (kind: Filter): number =>
          kind === "all" ? all.length : all.filter((item) => item.kind === (kind as CopyKind)).length;
        const filterStyled = FILTERS.map((kind) =>
          kind === filter
            ? theme.style(`${kind} ${countFor(kind)}`, { fg: oc("accent"), bold: true })
            : theme.fg("dim", `${kind} ${countFor(kind)}`),
        ).join(theme.fg("dim", " · "));

        const lines: string[] = [];
        lines.push(`${accent(theme, tag(G.copy || COPY_GLYPH, "COPY"))}${theme.fg("dim", ` · ${filterLabel(all)}`)}`);
        lines.push(
          theme.fg(
            "dim",
            `j/k move · tab kind · ${G.enter || "enter"} / click copy · esc cancel`,
          ),
        );
        lines.push(filterStyled);
        lines.push("");
        bodyOffset = 4;
        const rowWidth = Math.max(20, width - 4);
        for (let offset = 0; offset < maxRows; offset += 1) {
          const index = windowStart + offset;
          const item = list[index];
          lines.push(item ? elementRow(theme, item, index, rowWidth, index === cursor) : "");
        }
        if (list.length === 0) lines.push(theme.fg("dim", "no elements for this filter"));

        cachedWidth = width;
        cachedLines = cardLines(theme, width, lines);
        return cachedLines;
      };

      return {
        render,
        handleMouse(event: { type: string; button?: string; y: number }) {
          if (event.type !== "click" || event.button !== "left") return undefined;
          const local = event.y - 1 - bodyOffset;
          if (local < 0 || local >= visibleItems) return { handled: true };
          const item = rows()[windowStart + local];
          if (!item) return { handled: true };
          cursor = windowStart + local;
          invalidate();
          finish(item);
          return { handled: true };
        },
        handleInput(data: string) {
          if (matchesKey(data, Key.escape) || matchesKey(data, "ctrl+c") || data === "q") {
            done();
            return;
          }
          if (matchesKey(data, Key.tab)) {
            cycleFilter();
            return;
          }
          if (matchesKey(data, Key.up) || data === "k") {
            move(-1);
            return;
          }
          if (matchesKey(data, Key.down) || data === "j") {
            move(1);
            return;
          }
          if (matchesKey(data, Key.pageUp) || matchesKey(data, "ctrl+u")) {
            move(-8);
            return;
          }
          if (matchesKey(data, Key.pageDown) || matchesKey(data, "ctrl+d")) {
            move(8);
            return;
          }
          if (matchesKey(data, Key.enter) || matchesKey(data, Key.space)) {
            const item = rows()[cursor];
            if (item) finish(item);
            return;
          }
          const digit = /^([1-4])$/.exec(data);
          if (digit) {
            const next = FILTERS[Number(digit[1]) - 1];
            if (next) {
              filter = next;
              cursor = 0;
              invalidate();
              tui.requestRender();
            }
          }
        },
        invalidate,
      };
    },
    {
      overlay: true,
      overlayOptions: { anchor: "center", width: "68%", maxHeight: "70%" },
      blocked: { kind: "question", message: "Copy element" },
    },
  );
}

export default function piCopy(pi: ExtensionAPI): void {
  installInlineCopyButtons();
  installSelectionIsolation();

  pi.registerCommand("copy-el", {
    description: "Copy an inline code span, code block or message (clean source)",
    handler: async (_args, ctx) => {
      await openCopyPicker(ctx);
    },
  });

  pi.registerShortcut("alt+y", {
    description: "Copy element picker (inline code, code block, message)",
    handler: async (ctx) => {
      await openCopyPicker(ctx);
    },
  });

  registerLeader({
    keys: "y c",
    label: "copy code / inline / message",
    hint: "clean source · click or enter",
    run: (ctx) => openCopyPicker(ctx),
  });
}
