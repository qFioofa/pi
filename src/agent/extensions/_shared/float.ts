/**
 * pi-float — the pure half of the floating lazygit / nvim window.
 *
 * Pi's TUI cannot host a real pty (`node-pty` is not shipped and extensions
 * cannot link native modules), so the window is a *relay*: the app runs in a
 * detached tmux session sized to the overlay, `tmux capture-pane -p -e` turns
 * the pane into styled lines, and keystrokes go back with `send-keys -H`.
 * Everything here is side-effect free — binary lookup, geometry, argv building,
 * capture cleanup — so `scripts/float-check.mts` can test it without a TUI.
 */
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";
import { fit } from "./opencode.ts";

export type FloatAppId = "lazygit" | "nvim";

export interface FloatApp {
  id: FloatAppId;
  /** label in the frame and in notifications */
  title: string;
  /** first choice on `PATH` */
  binary: string;
  /** next choices, in order, when `binary` is missing (`$NAME` → env lookup) */
  chain: string[];
  /** env var holding an explicit path or command name */
  env: string;
  /** nix attribute for the "not installed" hint */
  install: string;
  /** how the command is described in `/float` and in the fallback notice */
  hint: string;
}

export const FLOAT_APPS: Record<FloatAppId, FloatApp> = {
  lazygit: {
    id: "lazygit",
    title: "lazygit",
    binary: "lazygit",
    chain: [],
    env: "PI_LAZYGIT",
    install: "pkgs.lazygit",
    hint: "git status, staging and commits",
  },
  nvim: {
    id: "nvim",
    title: "nvim",
    binary: "nvim",
    // nvim → $VISUAL → $EDITOR → vim → vi: an editor is an editor, and the
    // window works the same for all of them.
    chain: ["$VISUAL", "$EDITOR", "vim", "vi"],
    env: "PI_NVIM",
    install: "pkgs.neovim",
    hint: "edit files in the project",
  },
};

/** tmux socket name for every pi-float window; `PI_FLOAT_SOCKET` overrides. */
export const FLOAT_SOCKET = "pi-float";
/** tmux binary the window needs; `PI_FLOAT_TMUX` overrides. */
export const FLOAT_TMUX_ENV = "PI_FLOAT_TMUX";

export interface ResolvedBinary {
  /** absolute path when it exists on disk, otherwise the bare command name */
  bin: string;
  /** candidate that matched: `lazygit`, `$EDITOR`, `vim`… */
  name: string;
  /** every candidate that was tried, in order — used by the install hint */
  tried: string[];
}

function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** First executable named `name` on `PATH` (a path with `/` is checked as-is). */
export function which(name: string, pathEnv: string): string | undefined {
  if (!name) return undefined;
  if (isAbsolute(name) || name.includes("/")) return isExecutable(name) ? name : undefined;
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Locate the binary for a float app: the `PI_*` override wins, then the app's
 * own name, then its fallback chain (`$VISUAL`, `$EDITOR`, …). Returns
 * `undefined` when nothing is installed, with `tried` still useful.
 */
export function resolveApp(
  app: FloatApp,
  env: NodeJS.ProcessEnv = process.env,
  pathEnv: string = env.PATH ?? "",
): (ResolvedBinary & { tried: string[] }) | { tried: string[] } {
  const tried: string[] = [];
  const candidates: string[] = [];
  const override = (env[app.env] ?? "").trim();
  if (override) candidates.push(override);
  candidates.push(app.binary, ...app.chain);

  for (const candidate of candidates) {
    // `$NAME` entries read the env var at resolve time (`$EDITOR` may be unset).
    const name = candidate.startsWith("$") ? (env[candidate.slice(1)] ?? "").trim() : candidate;
    if (!name) continue;
    // An editor override often carries arguments (`code -w`): take the command.
    const command = name.split(/\s+/)[0] ?? "";
    if (!command) continue;
    tried.push(candidate.startsWith("$") ? candidate : command);
    const bin = which(command, pathEnv);
    if (bin) return { bin, name: candidate, tried };
  }
  return { tried };
}

export interface FloatGeometry {
  /** overlay frame, in cells (includes both borders) */
  cols: number;
  rows: number;
  /** tmux pane inside the frame: one column per cell, one row per line */
  paneCols: number;
  paneRows: number;
  /** false when the terminal is too small for a usable window */
  fits: boolean;
  /** index of the top-left frame cell (centered, one cell of margin) */
  left: number;
  top: number;
}

const MIN_PANE_COLS = 24;
const MIN_PANE_ROWS = 6;

/**
 * Overlay frame = terminal minus a one-cell margin on every side; the pane is
 * the frame minus its two border columns/rows. The frame is centered, so the
 * margins stay even on odd terminals.
 */
export function floatGeometry(termCols: number, termRows: number): FloatGeometry {
  const cols = Math.max(0, Math.min(termCols, Math.max(MIN_PANE_COLS + 2, termCols - 2)));
  const rows = Math.max(0, Math.min(termRows, Math.max(MIN_PANE_ROWS + 2, termRows - 2)));
  const paneCols = Math.max(0, cols - 2);
  const paneRows = Math.max(0, rows - 2);
  return {
    cols,
    rows,
    paneCols,
    paneRows,
    fits: paneCols >= MIN_PANE_COLS && paneRows >= MIN_PANE_ROWS,
    left: Math.max(0, Math.floor((termCols - cols) / 2)),
    top: Math.max(0, Math.floor((termRows - rows) / 2)),
  };
}

/** `pi-float-<pid>-<seq>-<app>` — unique per window, no `:` or `.` (tmux targets). */
export function sessionName(app: FloatAppId, pid: number, seq: number): string {
  return `pi-float-${pid}-${seq}-${app}`;
}

/** Sessions left behind by a pi process that is no longer alive. */
export function staleSessions(
  names: string[],
  isAlive: (pid: number) => boolean,
  ownPid: number,
): string[] {
  const stale: string[] = [];
  for (const name of names) {
    const match = /^pi-float-(\d+)-\d+-(lazygit|nvim)$/.exec(name);
    if (!match) continue;
    const pid = Number(match[1]);
    if (pid === ownPid || isAlive(pid)) continue;
    stale.push(name);
  }
  return stale;
}

/** Single-quoted POSIX word: tmux runs the pane command through `sh -c`. */
export function quoteArg(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Command string for `tmux new-session` (it joins argv and hands it to the shell). */
export function shellCommand(bin: string, args: string[] = []): string {
  return [bin, ...args].map(quoteArg).join(" ");
}

/** `-L <socket> -f /dev/null -u`: private server, no user config, UTF-8. */
export function tmuxPrefix(socket = FLOAT_SOCKET): string[] {
  return ["-L", socket, "-f", "/dev/null", "-u"];
}

export interface NewSessionOptions {
  session: string;
  bin: string;
  args?: string[];
  cwd: string;
  cols: number;
  rows: number;
}

export function newSessionArgs(options: NewSessionOptions): string[] {
  return [
    "new-session",
    "-d",
    "-s",
    options.session,
    "-c",
    options.cwd,
    "-x",
    String(Math.max(1, Math.floor(options.cols))),
    "-y",
    String(Math.max(1, Math.floor(options.rows))),
    shellCommand(options.bin, options.args ?? []),
  ];
}

const CURSOR_FORMAT = "#{cursor_x},#{cursor_y},#{cursor_flag}";

export interface PaneCursor {
  x: number;
  y: number;
  visible: boolean;
}

export function captureArgs(session: string): string[] {
  // One tmux call per frame: the pane text plus where its cursor sits. nvim
  // does not paint a cursor itself — the terminal is supposed to draw it — so
  // without this the overlay would have no visible insertion point.
  //
  // `-e` keeps SGR attributes (color, bold, reverse) so the pane looks like the
  // app drew it; `-J` is deliberately absent — joined lines would be wider than
  // the pane, and physical rows are exactly what the overlay renders.
  return [
    "capture-pane",
    "-p",
    "-e",
    "-t",
    session,
    ";",
    "display",
    "-p",
    "-t",
    session,
    CURSOR_FORMAT,
  ];
}

/** Split a combined capture into pane text and the `x,y,flag` cursor line. */
export function splitCapture(output: string): { text: string; cursor?: PaneCursor } {
  const lines = output.split("\n");
  // Both tmux commands end with a newline, so the cursor sits before trailing
  // empty entries rather than strictly last.
  let index = lines.length - 1;
  while (index >= 0 && lines[index] === "") index -= 1;
  const match = index >= 0 ? /^(\d+),(\d+),(\d+)$/.exec(lines[index].trim()) : null;
  if (!match) return { text: output };
  lines.splice(index, 1);
  return {
    text: lines.join("\n"),
    cursor: {
      x: Number(match[1]),
      y: Number(match[2]),
      visible: match[3] === "1",
    },
  };
}

/**
 * Draw the app's cursor as a reverse-video cell. The pane line is plain text
 * plus SGR, so inserting `7m`/`27m` around one cell keeps its width and lets
 * the color underneath show through.
 */
export function paintCursor(line: string, col: number): string {
  if (col < 0) return line;
  const width = visibleWidth(line);
  if (col >= width) return line;
  const before = sliceByColumn(line, 0, col);
  const at = sliceByColumn(line, col, 1);
  if (at === "") return line; // a wide character straddles the cell
  const next = visibleWidth(before) + visibleWidth(at);
  return `${before}\x1b[7m${at}\x1b[27m${sliceByColumn(line, next, Math.max(0, width - next))}`;
}

export function resizeArgs(session: string, cols: number, rows: number): string[] {
  return [
    "resize-window",
    "-t",
    session,
    "-x",
    String(Math.max(1, Math.floor(cols))),
    "-y",
    String(Math.max(1, Math.floor(rows))),
  ];
}

export function killSessionArgs(session: string): string[] {
  return ["kill-session", "-t", session];
}

export function hasSessionArgs(session: string): string[] {
  return ["has-session", "-t", session];
}

/**
 * One keystroke → `send-keys -H` bytes. Hex avoids every quoting and key-name
 * pitfall: arrows arrive as `1b 5b 41`, `п` as `d0 bf`, and tmux writes exactly
 * those bytes into the pane.
 */
export function keyHexes(data: string): string[] {
  if (!data) return [];
  return [...Buffer.from(data, "utf8")].map((byte) => byte.toString(16).padStart(2, "0"));
}

export function sendKeysArgs(session: string, data: string): string[] | undefined {
  const bytes = keyHexes(data);
  if (bytes.length === 0) return undefined;
  return ["send-keys", "-H", "-t", session, ...bytes];
}

/**
 * Keys and the frame they produce in one tmux call: `send-keys … ; capture-pane
 * … ; display …`. Two spawns per keystroke felt like typing through molasses —
 * the reply now arrives in the same round trip that wrote the key.
 */
export function sendAndCaptureArgs(session: string, data: string): string[] | undefined {
  const keys = sendKeysArgs(session, data);
  if (!keys) return undefined;
  return [...keys, ";", ...captureArgs(session)];
}

/**
 * Drop everything except SGR from a captured line. `capture-pane -e` is a
 * screen dump and should only carry `ESC[…m`, but a hyperlink or a stray mode
 * change from the app must not leak into pi's renderer.
 */
/** A captured line is normally plain text plus SGR; this is the fast check. */
const ONLY_SGR = /^(?:[^\x1b]|\x1b\[[0-9;]*m)+$/;

const isParam = (code: number): boolean =>
  (code >= 48 && code <= 57) || code === 59 || code === 58 || code === 63 ||
  (code >= 60 && code <= 62) || code === 33;

const isIntermediate = (code: number): boolean => code >= 32 && code <= 47;

/**
 * Drop everything except SGR from a captured line. `capture-pane -e` is a
 * screen dump and should only carry `ESC[…m`, but a hyperlink or a stray mode
 * change from the app must not leak into pi's renderer.
 *
 * The scan is only reached when a line holds something other than SGR: lazygit
 * and nvim color every line, and a char-by-char pass over 36 rows is the
 * difference between a 3.5 ms and a 0.1 ms frame.
 */
export function sanitizeLine(input: string): string {
  if (!input.includes("\x1b") || ONLY_SGR.test(input)) return input;
  let out = "";
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch !== "\x1b") {
      out += ch;
      i += 1;
      continue;
    }
    const next = input[i + 1];
    if (next === "[") {
      let j = i + 2;
      while (j < input.length && isParam(input.charCodeAt(j))) j += 1;
      while (j < input.length && isIntermediate(input.charCodeAt(j))) j += 1;
      const final = input[j];
      if (final === undefined) break;
      if (final === "m") out += input.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (next === "]") {
      let j = i + 2;
      while (j < input.length) {
        if (input[j] === "\x07") break;
        if (input[j] === "\x1b" && input[j + 1] === "\\") break;
        j += 1;
      }
      i = input[j] === "\x07" ? j + 1 : Math.min(input.length, j + 2);
      continue;
    }
    // Unknown two-byte escape: drop it and its introducer.
    i += 2;
  }
  return out;
}

/**
 * A capture (pane text) → exactly `rows` overlay lines of exactly `cols` cells.
 * Trailing blank rows are dropped by tmux, short rows are padded, and long rows
 * (wide characters at the edge) are clipped with `fit`.
 */
export function captureFrame(text: string, cols: number, rows: number): string[] {
  // Tolerate a combined capture: the cursor line is not a pane row.
  const lines = splitCapture(text).text.replace(/\r/g, "").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const frame = lines
    .slice(0, Math.max(0, rows))
    .map((line) => fit(sanitizeLine(line), cols));
  while (frame.length < rows) frame.push(" ".repeat(Math.max(0, cols)));
  return frame;
}

export interface FloatPlan {
  /** what to run, or why nothing can run */
  ok: boolean;
  reason?: string;
  bin?: string;
  name?: string;
  install?: string;
}

/**
 * Decide what a `/lazygit` or `/nvim` press should do when the binary is
 * missing: the chain already covers `$EDITOR`/`vi`, so a miss means "nothing on
 * this machine can do the job" — say which package provides it.
 */
export function planApp(app: FloatApp, env: NodeJS.ProcessEnv = process.env): FloatPlan {
  const resolved = resolveApp(app, env, env.PATH ?? "");
  if ("bin" in resolved) {
    return { ok: true, bin: resolved.bin, name: resolved.name };
  }
  const tried = resolved.tried.length > 0 ? resolved.tried.join(", ") : app.binary;
  return {
    ok: false,
    reason: `${app.title} not found (tried ${tried})`,
    install: app.install,
  };
}
