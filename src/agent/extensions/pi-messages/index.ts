import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  Theme,
} from "@earendil-works/pi-coding-agent";
import {
  Key,
  Markdown,
  matchesKey,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  type TUI,
} from "@earendil-works/pi-tui";
import { CRIMSON, G, accent, tag } from "../_shared/glyphs.ts";
import { oc } from "../_shared/opencode.ts";
import { cardLines } from "../_shared/overlay.ts";
import { registerLeader } from "../_shared/leader.ts";

type Role = "user" | "assistant";
type Focus = "list" | "doc";

interface ChatMessage {
  id: string;
  role: Role;
  /** full message text (text blocks only) */
  text: string;
  /** first meaningful line, collapsed */
  preview: string;
  /** entry clock time, HH:MM */
  time: string;
  /**
   * 1-based order among the transcript blocks that carry an OSC 133 prompt zone
   * (every user prompt + every final agent answer). Used to locate the message
   * when the transcript components do not expose a session entry id.
   */
  zone: number;
}

interface PickerResult {
  message: ChatMessage;
  action: "jump" | "fork" | "clone";
}

const FILTERS = ["all", "you", "agent"] as const;
type Filter = (typeof FILTERS)[number];

const OSC_ZONE_START = "\u001b]133;A";

/* ------------------------------------------------------------------ session */

function contentBlocks(content: unknown): Array<{ type?: string; text?: unknown }> {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [];
  return content.filter((part): part is { type?: string; text?: unknown } =>
    Boolean(part) && typeof part === "object",
  );
}

function blockText(content: unknown): string {
  return contentBlocks(content)
    .filter((part) => part.type === "text")
    .map((part) => String(part.text ?? ""))
    .join("\n")
    .trim();
}

function hasToolCalls(content: unknown): boolean {
  return contentBlocks(content).some(
    (part) => part.type === "toolCall" || part.type === "tool_call",
  );
}

function firstLine(text: string): string {
  const line = text.split("\n").find((candidate) => candidate.trim() !== "") ?? "";
  return line.replace(/\s+/g, " ").trim();
}

function clockTime(timestamp: string | undefined): string {
  if (!timestamp) return "--:--";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "--:--";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/**
 * Messages of the active branch: everything the user wrote and the agent's
 * final answers (assistant turns without tool calls).
 */
function collectMessages(ctx: ExtensionContext): ChatMessage[] {
  const branch =
    (ctx.sessionManager as { getBranch?: () => unknown[] }).getBranch?.() ?? [];
  const messages: ChatMessage[] = [];
  let zone = 0;

  for (const raw of branch) {
    const entry = raw as {
      id?: string;
      type?: string;
      timestamp?: string;
      message?: { role?: string; content?: unknown };
    };
    if (entry?.type !== "message" || !entry.message) continue;
    const role = entry.message.role;
    if (role !== "user" && role !== "assistant") continue;
    if (role === "assistant" && hasToolCalls(entry.message.content)) continue;
    zone += 1;

    const text = blockText(entry.message.content);
    if (!text) continue;
    messages.push({
      id: entry.id ?? "",
      role,
      text,
      preview: firstLine(text),
      time: clockTime(entry.timestamp),
      zone,
    });
  }
  return messages;
}

/* --------------------------------------------------------------- jump logic */

interface ScrollViewLike {
  scrollTop: number;
  viewportHeight?: number;
  scrollTo(row: number): void;
}

interface LayoutBoxLike {
  component?: { messageId?: string };
  rect: { x: number; y: number; width: number; height: number };
  children: LayoutBoxLike[];
  scrollContentLines?: readonly string[];
  scrollView?: ScrollViewLike;
}

interface TuiInternals {
  currentLayout?: { root?: LayoutBoxLike };
  getPrimaryScrollView?: () => ScrollViewLike | undefined;
  requestViewRender?: () => void;
}

function findScrollBox(box: LayoutBoxLike | undefined): LayoutBoxLike | undefined {
  if (!box) return undefined;
  if (box.scrollView && Array.isArray(box.scrollContentLines)) return box;
  for (const child of box.children ?? []) {
    const found = findScrollBox(child);
    if (found) return found;
  }
  return undefined;
}

function findMessageBox(
  box: LayoutBoxLike | undefined,
  id: string,
): LayoutBoxLike | undefined {
  if (!box || !id) return undefined;
  if (box.component?.messageId === id) return box;
  for (const child of box.children ?? []) {
    const found = findMessageBox(child, id);
    if (found) return found;
  }
  return undefined;
}

function zoneRow(lines: readonly string[], zone: number): number | undefined {
  if (zone <= 0) return undefined;
  let seen = 0;
  for (let index = 0; index < lines.length; index += 1) {
    if (!(lines[index] ?? "").startsWith(OSC_ZONE_START)) continue;
    seen += 1;
    if (seen === zone) return index;
  }
  return undefined;
}

function normalizeLine(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

function textRow(lines: readonly string[], message: ChatMessage): number | undefined {
  const probe = normalizeLine(message.preview).slice(0, 24);
  if (probe.length < 4) return undefined;
  const hits: number[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const plain = normalizeLine(stripTerminalSequences(lines[index] ?? ""));
    if (plain.includes(probe)) hits.push(index);
  }
  if (hits.length === 0) return undefined;
  return hits[Math.min(Math.max(message.zone - 1, 0), hits.length - 1)];
}

/** Scroll the fullscreen transcript so the message becomes visible. */
function jumpToMessage(tui: TUI | undefined, message: ChatMessage): boolean {
  if (!tui) return false;
  const internals = tui as unknown as TuiInternals;
  const frame = internals.currentLayout;
  const scrollView = internals.getPrimaryScrollView?.();
  if (!frame?.root || !scrollView) return false;

  const scrollBox = findScrollBox(frame.root);
  const lines = scrollBox?.scrollContentLines ?? [];
  const contentTop = scrollBox?.children?.[0]?.rect?.y;

  let row: number | undefined;
  const target = findMessageBox(frame.root, message.id);
  if (target && typeof contentTop === "number") {
    const candidate = target.rect.y - contentTop;
    if (candidate >= 0 && candidate <= lines.length) row = candidate;
  }
  if (row === undefined) row = zoneRow(lines, message.zone);
  if (row === undefined) row = textRow(lines, message);
  if (row === undefined) return false;

  const viewport = scrollBox?.rect.height || scrollView.viewportHeight || 1;
  const top = Math.max(0, row - Math.max(1, Math.floor(viewport / 3)));
  scrollView.scrollTo(top);
  internals.requestViewRender?.();
  tui.requestRender();
  return true;
}

/* ------------------------------------------------------------------ drawing */

function padLine(value: string, width: number): string {
  const clipped = truncateToWidth(value, width, "…", true);
  return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

function listRow(
  theme: Theme,
  message: ChatMessage,
  index: number,
  width: number,
  selected: boolean,
): string {
  const marker = selected ? G.marker || ">" : " ";
  const number = String(index + 1).padStart(3, " ");
  const role = message.role === "user" ? G.you || ">" : G.ai || "<";
  const head = `${marker} ${number} ${role} ${message.time} `;
  const preview = truncateToWidth(
    message.preview,
    Math.max(4, width - visibleWidth(head)),
    "…",
    true,
  );
  const plain = padLine(`${head}${preview}`, width);
  if (selected) {
    return theme.style(plain, { fg: oc("accent"), bold: true });
  }
  const styledHead = ` ${theme.fg("dim", number)} ${
    message.role === "user" ? theme.style(role, { fg: CRIMSON }) : theme.fg("success", role)
  } ${theme.fg("dim", message.time)} `;
  return `${styledHead}${theme.fg("text", preview)}`;
}

interface PaneLayout {
  rowW: number;
  leftW: number;
  rightW: number;
  bodyRows: number;
}

/* --------------------------------------------------------------- the window */

async function openMessages(
  ctx: ExtensionContext,
  initialFilter: Filter,
): Promise<PickerResult | undefined> {
  if (!ctx.hasUI || ctx.mode !== "tui") {
    ctx.ui.notify("messages: the window needs TUI mode", "info");
    return undefined;
  }

  const all = collectMessages(ctx);
  if (all.length === 0) {
    ctx.ui.notify("messages: nothing in this branch yet", "info");
    return undefined;
  }

  let tuiRef: TUI | undefined;

  const picked = await ctx.ui.custom<PickerResult | undefined>(
    (tui, theme, _keybindings, done) => {
      tuiRef = tui;
      let filter: Filter = initialFilter;
      let focus: Focus = "list";
      let cursor = 0;
      let docOffset = 0;
      let cachedWidth: number | undefined;
      let cachedLines: string[] | undefined;
      const markdown = new Map<string, Markdown>();
      let docCache: { id: string; width: number; lines: string[] } | undefined;
      let layout: PaneLayout = { rowW: 60, leftW: 24, rightW: 35, bodyRows: 10 };

      const refresh = () => {
        cachedWidth = undefined;
        cachedLines = undefined;
        docCache = undefined;
      };

      const invalidate = () => {
        refresh();
        markdown.clear();
      };

      const listRows = (): ChatMessage[] =>
        all.filter((message) =>
          filter === "all"
            ? true
            : filter === "you"
              ? message.role === "user"
              : message.role === "assistant",
        );

      const clamp = (list: ChatMessage[], index: number): number =>
        Math.min(Math.max(index, 0), Math.max(0, list.length - 1));

      const selected = (): ChatMessage | undefined => {
        const list = listRows();
        return list[clamp(list, cursor)];
      };

      const documentFor = (message: ChatMessage): Markdown => {
        const cached = markdown.get(message.id);
        if (cached) return cached;
        const doc = new Markdown(message.text, 1, 0, getMarkdownTheme(), {
          color: (value: string) => theme.fg("text", value),
        });
        markdown.set(message.id, doc);
        return doc;
      };

      const docLines = (width: number): string[] => {
        const message = selected();
        if (!message) return [];
        if (docCache && docCache.id === message.id && docCache.width === width) {
          return docCache.lines;
        }
        const lines = [...documentFor(message).render(width)];
        docCache = { id: message.id, width, lines };
        return lines;
      };

      const maxDocOffset = (): number =>
        Math.max(0, docLines(layout.rightW).length - layout.bodyRows);

      const scrollDoc = (delta: number) => {
        docOffset = Math.min(Math.max(docOffset + delta, 0), maxDocOffset());
        refresh();
      };

      const moveCursor = (delta: number) => {
        cursor = clamp(listRows(), cursor + delta);
        docOffset = 0;
        refresh();
      };

      const cycleFilter = () => {
        const current = selected();
        filter = FILTERS[(FILTERS.indexOf(filter) + 1) % FILTERS.length];
        const list = listRows();
        const index = current ? list.indexOf(current) : -1;
        cursor = index >= 0 ? index : clamp(list, cursor);
        docOffset = 0;
        refresh();
      };

      const render = (width: number): string[] => {
        if (cachedLines && cachedWidth === width) return cachedLines;
        const list = listRows();
        cursor = clamp(list, cursor);

        const rowW = Math.max(48, width - 2);
        const leftW = Math.min(44, Math.max(22, Math.round(rowW * 0.36)));
        const rightW = Math.max(18, rowW - leftW - 1);
        const termRows = tui.terminal?.rows ?? 24;
        const bodyRows = Math.max(5, Math.min(40, Math.floor(termRows * 0.8) - 7));
        layout = { rowW, leftW, rightW, bodyRows };
        docOffset = Math.min(docOffset, maxDocOffset());

        const lines: string[] = [];
        const current = list[cursor];
        const doc = docLines(rightW);
        const meta = current
          ? `${current.role === "user" ? tag(G.you, "you") : tag(G.ai, "agent")} · ${current.time}`
          : "—";
        lines.push(
          `${accent(theme, tag(G.chat || G.msgs, "MESSAGES"))}${theme.fg(
            "dim",
            ` · ${list.length}/${all.length} · ${filter} · ${meta} · focus ${focus}`,
          )}`,
        );
        lines.push(
          theme.fg(
            "dim",
            focus === "list"
              ? `j/k select · tab content · ctrl+f filter · ${G.enter || "enter"} jump · f fork (F clone) · esc`
              : `j/k scroll · ctrl+d/u page · tab list · ${G.enter || "enter"} jump · f fork (F clone) · esc`,
          ),
        );
        lines.push(
          `${theme.fg("dim", padLine(" history", leftW))}${theme.fg("dim", "│")}${theme.fg(
            "dim",
            ` content · ${doc.length} lines · ${focus === "doc" ? "scrolling" : "tab to scroll"}`,
          )}`,
        );

        const windowRows = Math.min(bodyRows, Math.max(1, list.length));
        const start = Math.max(
          0,
          Math.min(cursor - Math.floor(windowRows / 2), list.length - windowRows),
        );

        for (let offset = 0; offset < bodyRows; offset += 1) {
          const listIndex = start + offset;
          const message = list[listIndex];
          const left = message
            ? listRow(theme, message, listIndex, leftW, listIndex === cursor)
            : " ".repeat(leftW);
          const docLine = doc[docOffset + offset] ?? "";
          lines.push(`${left}${theme.fg("dim", "│")}${padLine(docLine, rightW)}`);
        }

        const total = doc.length;
        const position = total > bodyRows ? `${docOffset + 1}-${Math.min(total, docOffset + bodyRows)}/${total}` : `${total} lines`;
        lines.push(
          theme.fg(
            "dim",
            padLine(
              ` ${cursor + 1}/${list.length} · ${position} · f fork · enter jump`,
              rowW,
            ),
          ),
        );

        cachedWidth = width;
        cachedLines = cardLines(theme, width, lines);
        return cachedLines;
      };

      const finish = (action: PickerResult["action"]) => {
        const message = selected();
        if (message) done({ message, action });
      };

      return {
        render,
        handleMouse(event: {
          type: string;
          x: number;
          wheelDelta?: number;
        }) {
          if (event.type !== "wheel" || !event.wheelDelta) return undefined;
          const lines = Math.max(1, Math.abs(event.wheelDelta));
          if (event.x < layout.leftW) {
            moveCursor(event.wheelDelta > 0 ? lines : -lines);
          } else {
            scrollDoc(event.wheelDelta > 0 ? lines : -lines);
          }
          tui.requestRender();
          return { handled: true };
        },
        handleInput(data: string) {
          const page = Math.max(1, layout.bodyRows - 2);
          if (matchesKey(data, Key.escape) || matchesKey(data, "ctrl+c")) {
            done(undefined);
            return;
          }
          if (matchesKey(data, Key.tab)) {
            focus = focus === "list" ? "doc" : "list";
            refresh();
            tui.requestRender();
            return;
          }
          if (matchesKey(data, Key.enter)) {
            finish("jump");
            return;
          }
          if (data === "f") {
            finish("fork");
            return;
          }
          if (data === "F") {
            finish("clone");
            return;
          }
          if (data === "q") {
            done(undefined);
            return;
          }

          if (focus === "list") {
            if (matchesKey(data, Key.up) || data === "k") {
              moveCursor(-1);
            } else if (matchesKey(data, Key.down) || data === "j") {
              moveCursor(1);
            } else if (matchesKey(data, Key.pageUp) || matchesKey(data, "ctrl+u")) {
              moveCursor(-8);
            } else if (matchesKey(data, Key.pageDown) || matchesKey(data, "ctrl+d")) {
              moveCursor(8);
            } else if (matchesKey(data, Key.home) || data === "g") {
              cursor = 0;
              docOffset = 0;
              refresh();
            } else if (matchesKey(data, Key.end) || data === "G") {
              cursor = clamp(listRows(), listRows().length - 1);
              docOffset = 0;
              refresh();
            } else if (matchesKey(data, "ctrl+f")) {
              cycleFilter();
            } else {
              return;
            }
            tui.requestRender();
            return;
          }

          if (matchesKey(data, Key.up) || data === "k") {
            scrollDoc(-1);
          } else if (matchesKey(data, Key.down) || data === "j") {
            scrollDoc(1);
          } else if (
            matchesKey(data, Key.pageDown) ||
            matchesKey(data, "ctrl+d") ||
            matchesKey(data, Key.space)
          ) {
            scrollDoc(page);
          } else if (matchesKey(data, Key.pageUp) || matchesKey(data, "ctrl+u")) {
            scrollDoc(-page);
          } else if (matchesKey(data, "ctrl+f")) {
            scrollDoc(layout.bodyRows);
          } else if (matchesKey(data, "ctrl+b")) {
            scrollDoc(-layout.bodyRows);
          } else if (matchesKey(data, Key.home) || data === "g") {
            docOffset = 0;
            refresh();
          } else if (matchesKey(data, Key.end) || data === "G") {
            docOffset = maxDocOffset();
            refresh();
          } else {
            return;
          }
          tui.requestRender();
        },
        invalidate,
      };
    },
    {
      overlay: true,
      overlayOptions: { anchor: "center", width: "92%", maxHeight: "88%" },
      blocked: { kind: "question", message: "message history" },
    },
  );

  if (picked?.action === "jump") {
    if (!jumpToMessage(tuiRef, picked.message)) {
      ctx.ui.notify(
        "messages: could not locate that message in the transcript (fullscreen mode required)",
        "info",
      );
    }
    return undefined;
  }

  return picked;
}

/* ---------------------------------------------------------------- extension */

type ForkableContext = ExtensionContext & Pick<ExtensionCommandContext, "fork" | "waitForIdle">;

/**
 * `/messages` runs as a command and gets the command context (fork + waitForIdle);
 * the leader popup and `alt+g` receive a plain context. Narrow explicitly around
 * the runtime check so both paths keep working instead of trusting the cast.
 */
function canFork(ctx: ExtensionContext): ctx is ForkableContext {
  return typeof (ctx as Partial<ForkableContext>).fork === "function";
}

export default function piMessages(pi: ExtensionAPI) {
  let busy = false;

  async function show(ctx: ExtensionContext, args: string): Promise<void> {
    const value = args.trim().toLowerCase();
    const filter: Filter =
      value.startsWith("you") || value === "me"
        ? "you"
        : value.startsWith("agent") || value === "ai"
          ? "agent"
          : "all";
    busy = true;
    try {
      const result = await openMessages(ctx, filter);
      if (!result) return;
      if (!canFork(ctx)) {
        ctx.ui.notify("messages: fork is only available from /messages", "error");
        return;
      }
      await ctx.waitForIdle();
      try {
        const fork = await ctx.fork(result.message.id, {
          position: result.action === "clone" ? "at" : "before",
        });
        if (fork?.cancelled) {
          ctx.ui.notify("fork cancelled", "info");
        }
      } catch (error) {
        ctx.ui.notify(
          `messages: fork failed — ${error instanceof Error ? error.message : String(error)}`,
          "error",
        );
      }
    } finally {
      busy = false;
    }
  }

  pi.registerCommand("messages", {
    description:
      "History window: my prompts and the agent's answers, rendered markdown, enter jumps, f forks",
    handler: async (args, ctx) => {
      await show(ctx, args);
    },
  });

  pi.registerCommand("msgs", {
    description: "Alias for /messages",
    handler: async (args, ctx) => {
      await show(ctx, args);
    },
  });

  registerLeader({
    keys: "f m",
    label: "history: prompts + answers",
    run: (ctx) => show(ctx, ""),
  });
  registerLeader({
    keys: "i m",
    label: "history: agent answers only",
    run: (ctx) => show(ctx, "agent"),
  });

  pi.registerShortcut("alt+g", {
    description: "History window (/messages)",
    handler: async (ctx) => {
      if (busy) return;
      await show(ctx, "");
    },
  });
}
