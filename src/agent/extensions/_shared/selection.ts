/**
 * Fullscreen text selection has two jobs in this config:
 *
 *   1. Selecting in the chat is a *chat* selection. The rail, the sidebar, the
 *      input dock and floating overlays are UI and must never be highlighted
 *      or copied. Pi gates mouse selection on `hasOverlay()`, which counts
 *      non-capturing overlays — the always-visible project pill was enough to
 *      turn every drag into a whole-screen selection that copied borders and
 *      panels along with the answer.
 *   2. The selection highlight is painted after overlays. A non-capturing pill
 *      over the transcript was therefore reverse-videoed together with the
 *      text underneath it. The patched painter skips overlay rectangles.
 *
 * It also wires the copy buttons injected by `_shared/markdown.ts` and
 * `pi-chat`: clicking one copies the clean source (inline code, code block or
 * whole message), auto-selects that element in the transcript, and flashes
 * `Copied!`. Selection copy strips the injected button markers/glyphs too.
 */
import {
  TuiAltScreen,
  TuiMainScreen,
  sliceByColumn,
  stripTerminalSequences,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { copyToClipboard } from "@earendil-works/pi-coding-agent";
import {
  extractCodeFromLines,
  parseCopyButtons,
  stripCopyMarkers,
  stripCopyTokens,
  type CopyButton,
  type CopyKind,
} from "./copy.ts";

const INSTALLED = Symbol.for("qfioofa.copy.selection-patch");
const RESET_INSTALLED = Symbol.for("qfioofa.copy.main-resets");

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface OverlayBounds {
  row: number;
  col: number;
  width: number;
  height: number;
}

interface ScrollViewLike {
  scrollTop: number;
  scrollBy?(lines: number): number;
  scrollTo?(top: number): void;
}

interface LayoutBoxLike {
  rect: Rect;
  clip: Rect;
  children?: LayoutBoxLike[];
  scrollView?: ScrollViewLike;
  scrollContentLines?: readonly string[];
  component?: unknown;
}

interface LayoutFrameLike {
  root: LayoutBoxLike;
  primaryScrollView?: ScrollViewLike;
}

interface OverlayEntryLike {
  component?: { handleMouse?: unknown };
  options?: { nonCapturing?: boolean };
  hidden?: boolean;
  bounds?: OverlayBounds;
}

interface SelectionPoint {
  row: number;
  col: number;
  scrollView?: ScrollViewLike;
  boundary?: boolean;
}

interface SelectionRange {
  start: SelectionPoint;
  end: SelectionPoint;
}

// Private TuiAltScreen surface this patch reaches for. Runtime fields keep
// their names in the compiled package.
interface AltScreenLike {
  terminal: { columns: number; rows: number };
  currentLayout?: LayoutFrameLike;
  overlayStack?: OverlayEntryLike[];
  previousScreen?: string[];
  selectionAnchor?: SelectionPoint;
  selectionFocus?: SelectionPoint;
  selectionGranularity?: string;
  selectionInitialRange?: unknown;
  selectionPressActive?: boolean;
  selectionDragged?: boolean;
  lastClick?: unknown;
  isOverlayVisible?(entry: OverlayEntryLike): boolean;
  hasOverlay?(): boolean;
  getSelectionBounds?(): SelectionRange | undefined;
  getSelectionColumns?(
    line: string,
    row: number,
    selection: SelectionRange,
    minColumn?: number,
    maxColumn?: number,
  ): { start: number; end: number };
  requestRender?(): void;
  flash?(message: string, durationMs?: number): void;
}

function pointInRect(rect: Rect | OverlayBounds, x: number, y: number): boolean {
  const rx = "x" in rect ? rect.x : rect.col;
  const ry = "y" in rect ? rect.y : rect.row;
  return x >= rx && x < rx + rect.width && y >= ry && y < ry + rect.height;
}

function findScrollBox(
  box: LayoutBoxLike | undefined,
  scrollView: ScrollViewLike,
): LayoutBoxLike | undefined {
  if (!box) return undefined;
  if (box.scrollView === scrollView && Array.isArray(box.scrollContentLines)) return box;
  for (const child of box.children ?? []) {
    const found = findScrollBox(child, scrollView);
    if (found) return found;
  }
  return undefined;
}

function isImageLine(line: string): boolean {
  return line.includes("\x1b_G") || line.includes("\x1b]1337;");
}

function visibleOverlayBounds(tui: AltScreenLike): OverlayBounds[] {
  const stack = tui.overlayStack ?? [];
  const visible = (entry: OverlayEntryLike): boolean =>
    tui.isOverlayVisible ? tui.isOverlayVisible(entry) : !entry.hidden;
  return stack
    .filter((entry) => visible(entry) && entry.bounds)
    .map((entry) => entry.bounds as OverlayBounds);
}

function ansiLength(text: string, pos: number): number {
  if (text.charCodeAt(pos) !== 0x1b) return 0;
  const next = text[pos + 1];
  if (next === "[") {
    for (let index = pos + 2; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code >= 0x40 && code <= 0x7e) return index + 1 - pos;
    }
    return 0;
  }
  if (next === "]" || next === "_") {
    for (let index = pos + 2; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code === 0x07) return index + 1 - pos;
      if (code === 0x1b && text[index + 1] === "\\") return index + 2 - pos;
    }
  }
  return 0;
}

function ansiCodeAt(text: string, pos: number): string | undefined {
  const length = ansiLength(text, pos);
  return length > 0 ? text.slice(pos, pos + length) : undefined;
}

function highlight(text: string): string {
  let result = "\x1b[7m";
  let index = 0;
  while (index < text.length) {
    const code = ansiCodeAt(text, index);
    if (!code) {
      result += text[index];
      index += 1;
      continue;
    }
    result += code;
    if (code.endsWith("m")) result += "\x1b[7m";
    index += code.length;
  }
  return `${result}\x1b[27m`;
}

function setSelection(
  tui: AltScreenLike,
  scrollView: ScrollViewLike,
  start: { row: number; col: number },
  end: { row: number; col: number },
): void {
  tui.selectionAnchor = { ...start, scrollView };
  tui.selectionFocus = { ...end, scrollView, boundary: true };
  tui.selectionGranularity = "character";
  tui.selectionInitialRange = undefined;
  tui.selectionPressActive = false;
  tui.selectionDragged = false;
  tui.lastClick = undefined;
  tui.requestRender?.();
}

function flash(tui: AltScreenLike, message: string): void {
  try {
    tui.flash?.(message);
  } catch {
    // Older host without flash; the copy itself still succeeded.
  }
}

function rangeForElement(
  box: LayoutBoxLike,
  lines: readonly string[],
  row: number,
  hit: CopyButton,
): { start: { row: number; col: number }; end: { row: number; col: number } } | undefined {
  const entry = hit.entry;
  if (!entry) return undefined;
  const kind: CopyKind = entry.kind;

  if (kind === "inline") {
    const width = visibleWidth(entry.text);
    const endCol = Math.max(0, hit.col - 1);
    return {
      start: { row, col: Math.max(0, endCol - width) },
      end: { row, col: endCol },
    };
  }

  if (kind === "code") {
    let closing = lines.length - 1;
    for (let next = row + 1; next < lines.length; next += 1) {
      const plain = stripTerminalSequences(lines[next] ?? "");
      if (/^\s*─+\s*$/.test(plain)) {
        closing = next;
        break;
      }
    }
    const startRow = closing > row + 1 ? row + 1 : row;
    const endRow = closing > row + 1 ? closing - 1 : row;
    return {
      start: { row: startRow, col: 0 },
      end: { row: endRow, col: Math.max(1, box.rect.width) },
    };
  }

  // A message block: from this tag down to the next message tag.
  let endRow = row;
  for (let next = row + 1; next < lines.length; next += 1) {
    const buttons = parseCopyButtons(lines[next] ?? "");
    const nextMessage = buttons.find(
      (button) => button.entry?.kind === "message" && button.id !== hit.id,
    );
    if (nextMessage) break;
    endRow = next;
  }
  return {
    start: { row, col: 0 },
    end: { row: endRow, col: Math.max(1, box.rect.width) },
  };
}

function handleCopyButtonPress(tui: AltScreenLike, x: number, y: number): boolean {
  const layout = tui.currentLayout;
  const scrollView = layout?.primaryScrollView;
  if (!layout || !scrollView) return false;
  const box = findScrollBox(layout.root, scrollView);
  const lines = box?.scrollContentLines;
  if (!box || !lines || lines.length === 0) return false;
  if (!pointInRect(box.rect, x, y) || !pointInRect(box.clip, x, y)) return false;
  if (visibleOverlayBounds(tui).some((bounds) => pointInRect(bounds, x, y))) return false;

  const row = Math.max(
    0,
    Math.min(lines.length - 1, Math.round(scrollView.scrollTop + y - box.rect.y)),
  );
  const col = x - box.rect.x;
  const raw = lines[row] ?? "";
  const hit = parseCopyButtons(raw).find(
    (button) => col >= button.col && col < button.col + button.width,
  );
  if (!hit?.entry) return false;

  const text =
    hit.entry.kind === "code" ? extractCodeFromLines(lines, row) : hit.entry.text;
  const range = rangeForElement(box, lines, row, hit);
  if (range) setSelection(tui, scrollView, range.start, range.end);
  void copyToClipboard(text).then(
    () => flash(tui, "Copied!"),
    () => flash(tui, "Copy failed"),
  );
  return true;
}

export function installSelectionIsolation(): void {
  const proto = TuiAltScreen.prototype as unknown as {
    [INSTALLED]?: boolean;
    hasOverlay: () => boolean;
    handleSelectionMouseEvent: (event: { button: number; release?: boolean; x: number; y: number }) => void;
    handleMouseEvent: (raw: { button: number; release?: boolean; x: number; y: number }) => void;
    getActiveSelectionText: () => string | undefined;
    applySelection: (screen: string[], layout?: LayoutFrameLike) => string[];
    applyLineResets: (lines: string[]) => string[];
  };
  if (proto[INSTALLED]) return;
  proto[INSTALLED] = true;

  // Non-capturing overlays (the project pill) do not make the transcript
  // unselectable. Capturing overlays still own the mouse through the normal
  // dispatch path; visible overlay rectangles are masked in `applySelection`.
  proto.hasOverlay = function patchedHasOverlay(this: AltScreenLike): boolean {
    const stack = this.overlayStack ?? [];
    const visible = (entry: OverlayEntryLike): boolean =>
      this.isOverlayVisible ? this.isOverlayVisible(entry) : !entry.hidden;
    return stack.some((entry) => visible(entry) && !entry.options?.nonCapturing);
  };

  const originalSelectionMouse = proto.handleSelectionMouseEvent;
  proto.handleSelectionMouseEvent = function patchedSelectionMouse(
    this: AltScreenLike,
    event,
  ): void {
    const button = event.button & 3;
    const isPress = !event.release && (event.button & 32) === 0 && button === 0;
    if (isPress) {
      const layout = this.currentLayout;
      const scrollView = layout?.primaryScrollView;
      const box = layout && scrollView ? findScrollBox(layout.root, scrollView) : undefined;
      if (!box || !pointInRect(box.rect, event.x, event.y) || !pointInRect(box.clip, event.x, event.y)) {
        return;
      }
      if (visibleOverlayBounds(this).some((bounds) => pointInRect(bounds, event.x, event.y))) return;
    }
    originalSelectionMouse.call(this, event);
  };

  const originalHandleMouse = proto.handleMouseEvent;
  proto.handleMouseEvent = function patchedHandleMouse(
    this: AltScreenLike,
    raw,
  ): void {
    if (!raw.release && (raw.button & 3) === 0 && (raw.button & 32) === 0) {
      if (handleCopyButtonPress(this, raw.x, raw.y)) return;
    }
    originalHandleMouse.call(this, raw);
  };

  // Selection copy: strip injected buttons/markers from the selected slice.
  proto.getActiveSelectionText = function patchedSelectionText(this: AltScreenLike): string | undefined {
    const selection = this.getSelectionBounds?.();
    if (!selection) return undefined;
    let sourceLines: readonly string[] = this.previousScreen ?? [];
    if (selection.start.scrollView) {
      const layout = this.currentLayout;
      const box = layout ? findScrollBox(layout.root, selection.start.scrollView) : undefined;
      if (!box?.scrollContentLines) return undefined;
      sourceLines = box.scrollContentLines;
    }
    const out: string[] = [];
    for (let row = selection.start.row; row <= selection.end.row; row += 1) {
      const line = sourceLines[row] ?? "";
      if (isImageLine(line)) {
        out.push("");
        continue;
      }
      const columns = this.getSelectionColumns?.(line, row, selection) ?? { start: 0, end: 0 };
      let slice = sliceByColumn(line, columns.start, Math.max(0, columns.end - columns.start), true);
      slice = stripCopyTokens(slice);
      out.push(stripTerminalSequences(slice).trimEnd());
    }
    const text = out.join("\n");
    return text.length === 0 ? undefined : text;
  };

  // Selection painter: same geometry as Pi's, minus visible overlay cells.
  proto.applySelection = function patchedApplySelection(
    this: AltScreenLike,
    screen: string[],
    layout = this.currentLayout,
  ): string[] {
    const selection = this.getSelectionBounds?.();
    if (!selection) return screen;
    let screenSelection: SelectionRange = selection;
    let minRow = 0;
    let maxRow = screen.length - 1;
    let minColumn = 0;
    let maxColumn = this.terminal.columns;
    if (selection.start.scrollView) {
      if (!layout) return screen;
      const box = findScrollBox(layout.root, selection.start.scrollView);
      if (!box) return screen;
      const scrollTop = selection.start.scrollView.scrollTop;
      minRow = Math.max(0, box.rect.y, box.clip.y);
      maxRow = Math.min(screen.length - 1, box.rect.y + box.rect.height - 1, box.clip.y + box.clip.height - 1);
      minColumn = Math.max(0, box.rect.x, box.clip.x);
      maxColumn = Math.min(this.terminal.columns, box.rect.x + box.rect.width, box.clip.x + box.clip.width);
      screenSelection = {
        start: {
          ...selection.start,
          row: box.rect.y + selection.start.row - scrollTop,
          col: box.rect.x + selection.start.col,
        },
        end: {
          ...selection.end,
          row: box.rect.y + selection.end.row - scrollTop,
          col: box.rect.x + selection.end.col,
        },
      };
    }
    const overlays = visibleOverlayBounds(this);
    return screen.map((line, row) => {
      if (
        row < minRow ||
        row > maxRow ||
        row < screenSelection.start.row ||
        row > screenSelection.end.row ||
        isImageLine(line)
      ) {
        return line;
      }
      const columns = this.getSelectionColumns?.(line, row, screenSelection, minColumn, maxColumn);
      if (!columns || columns.end <= columns.start) return line;

      const blocked = overlays
        .filter((bounds) => row >= bounds.row && row < bounds.row + bounds.height)
        .map((bounds) => [bounds.col, bounds.col + bounds.width] as [number, number])
        .filter(([start, end]) => end > columns.start && start < columns.end)
        .sort((left, right) => left[0] - right[0]);
      const ranges: Array<[number, number]> = [];
      let cursor = columns.start;
      for (const [start, end] of blocked) {
        const from = Math.max(columns.start, Math.min(columns.end, start));
        if (from > cursor) ranges.push([cursor, from]);
        cursor = Math.max(cursor, Math.min(columns.end, end));
      }
      if (cursor < columns.end) ranges.push([cursor, columns.end]);
      if (ranges.length === 0) return line;

      const lineWidth = visibleWidth(line);
      let out = "";
      let position = 0;
      for (const [start, end] of ranges) {
        if (start > position) out += sliceByColumn(line, position, start - position, true);
        const selected = sliceByColumn(line, start, end - start, true);
        out += highlight(selected);
        position = end;
      }
      if (position < lineWidth) out += sliceByColumn(line, position, lineWidth - position, true);
      return out;
    });
  };

  const originalResets = proto.applyLineResets;
  proto.applyLineResets = function patchedResets(this: AltScreenLike, lines: string[]): string[] {
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (typeof line === "string" && line.includes("\x1b_pi:cp:")) {
        lines[index] = stripCopyMarkers(line);
      }
    }
    return originalResets.call(this, lines);
  };

  // Regular (non-fullscreen) rendering also must never leak the APC marker.
  const mainProto = TuiMainScreen.prototype as unknown as {
    [RESET_INSTALLED]?: boolean;
    applyLineResets?: (lines: string[]) => string[];
  };
  if (!mainProto[RESET_INSTALLED] && typeof mainProto.applyLineResets === "function") {
    mainProto[RESET_INSTALLED] = true;
    const mainResets = mainProto.applyLineResets;
    mainProto.applyLineResets = function patchedMainResets(lines: string[]): string[] {
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        if (typeof line === "string" && line.includes("\x1b_pi:cp:")) {
          lines[index] = stripCopyMarkers(line);
        }
      }
      return mainResets.call(this, lines);
    };
  }
}
