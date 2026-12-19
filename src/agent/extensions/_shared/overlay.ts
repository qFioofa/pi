import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { CRIMSON, G, accent, cursorMark } from "./glyphs.ts";
import { oc } from "./opencode.ts";

export interface CardOptions {
  padY?: boolean;
}

export function cardLines(
  theme: Theme,
  width: number,
  lines: string[],
  options: CardOptions = {},
): string[] {
  const innerW = Math.max(1, width - 2);
  const border = (value: string) => theme.style(value, { fg: CRIMSON });
  const body = options.padY === false ? lines : ["", ...lines, ""];
  const contentW = body.reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
  const leftPad = Math.max(0, Math.floor((innerW - contentW) / 2));
  const room = Math.max(1, innerW - leftPad);
  const row = (line: string) => {
    const clipped = truncateToWidth(line, room, "…", true);
    const right = " ".repeat(Math.max(0, innerW - leftPad - visibleWidth(clipped)));
    return `${border("│")}${" ".repeat(leftPad)}${clipped}${right}${border("│")}`;
  };
  return [
    `${border("╭")}${border("─".repeat(innerW))}${border("╮")}`,
    ...body.map(row),
    `${border("╰")}${border("─".repeat(innerW))}${border("╯")}`,
  ];
}

export interface SelectOverlayOptions {
  active?: number;
  width?: `${number}%`;
  hint?: string;
}

export async function selectOverlay(
  ctx: ExtensionContext,
  title: string,
  options: string[],
  opts: SelectOverlayOptions = {},
): Promise<string | undefined> {
  if (options.length === 0) return undefined;
  if (ctx.mode !== "tui") {
    return ctx.hasUI ? ctx.ui.select(title, options) : undefined;
  }

  return ctx.ui.custom<string | undefined>(
    (tui, theme, _keybindings, done) => {
      let cursor = Math.min(Math.max(opts.active ?? 0, 0), options.length - 1);
      let cachedWidth: number | undefined;
      let cachedLines: string[] | undefined;
      const invalidate = () => {
        cachedWidth = undefined;
        cachedLines = undefined;
      };
      const render = (width: number): string[] => {
        if (cachedLines && cachedWidth === width) return cachedLines;
        const lines: string[] = [];
        lines.push(accent(theme, title));
        lines.push(
          theme.fg(
            "dim",
            opts.hint ??
              `${G.up && G.down ? `${G.up}${G.down}` : "j/k"} move · ${G.enter || "enter"} select · esc cancel`,
          ),
        );
        lines.push("");
        options.forEach((option, index) => {
          const selected = index === cursor;
          const marker = cursorMark(theme, selected);
          const label = selected
            ? theme.style(option, { fg: oc("accent"), bold: true })
            : theme.fg("text", option);
          lines.push(`${marker}${label}`);
        });
        cachedWidth = width;
        cachedLines = cardLines(theme, width, lines);
        return cachedLines;
      };
      return {
        render,
        handleInput(data: string) {
          if (matchesKey(data, Key.escape) || matchesKey(data, "q")) {
            done(undefined);
            return;
          }
          if (matchesKey(data, Key.up) || matchesKey(data, "k")) {
            cursor = (cursor - 1 + options.length) % options.length;
            invalidate();
            tui.requestRender();
            return;
          }
          if (matchesKey(data, Key.down) || matchesKey(data, "j")) {
            cursor = (cursor + 1) % options.length;
            invalidate();
            tui.requestRender();
            return;
          }
          if (matchesKey(data, Key.enter) || matchesKey(data, Key.space)) {
            done(options[cursor]);
            return;
          }
          const digit = /^([1-9])$/.exec(data);
          if (digit) {
            const index = Number(digit[1]) - 1;
            if (index < options.length) done(options[index]);
          }
        },
        invalidate,
      };
    },
    {
      overlay: true,
      overlayOptions: { anchor: "center", width: opts.width ?? "60%", maxHeight: "70%" },
      // OSC 7501: the terminal tab says "blocked" while this dialog waits.
      blocked: { kind: "question", message: title },
    },
  );
}
