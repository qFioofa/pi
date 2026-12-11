/**
 * pi-float — lazygit and nvim in a near-fullscreen overlay, without leaving Pi.
 *
 * Pi's TUI cannot embed a real pty (no `node-pty`, and extensions cannot link
 * native modules), so the window is a tmux relay: the app runs in a detached
 * session sized to the overlay (`-x`/`-y`), `capture-pane -p -e` snapshots the
 * pane into styled lines, and `send-keys -H` forwards keystrokes as raw bytes.
 * The result is the real lazygit / nvim, interactive, drawn over the chat.
 *
 * Fallbacks, in order:
 *   - binary missing → nvim walks `$VISUAL`/`$EDITOR`/`vim`/`vi` first; when
 *     nothing is left, notify the nix package to install.
 *   - tmux missing, or the terminal is too small → hand the terminal over
 *     (`tui.stop()`/`tui.start()`), the same path Pi's external editor uses.
 *   - app quits / tmux dies → keep the last frame, `esc` or `ctrl+q` closes.
 *
 * Human-only on purpose: no tool is registered, so the model cannot edit past
 * the sandbox through nvim.
 *
 * Controls: `/lazygit` (`/lg`), `/nvim [path]` (`/vim`), `/float` status,
 * leader `w g` / `w e`. `ctrl+q` closes the window, every other key goes to the
 * app. Env: `PI_FLOAT=0` disables, `PI_FLOAT_SOCKET`/`PI_FLOAT_TMUX` pick the
 * backend, `PI_LAZYGIT`/`PI_NVIM` pick the binaries, `PI_FLOAT_POLL_MS` tunes
 * the refresh.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import type {
  ExtensionAPI,
  ExtensionContext,
  Theme,
} from "@earendil-works/pi-coding-agent";
import {
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type TUI,
} from "@earendil-works/pi-tui";
import {
  FLOAT_APPS,
  FLOAT_SOCKET,
  FLOAT_TMUX_ENV,
  captureArgs,
  captureFrame,
  floatGeometry,
  hasSessionArgs,
  killSessionArgs,
  newSessionArgs,
  paintCursor,
  planApp,
  resizeArgs,
  sendAndCaptureArgs,
  sessionName,
  splitCapture,
  staleSessions,
  tmuxPrefix,
  which,
  type FloatApp,
  type FloatAppId,
  type PaneCursor,
} from "../_shared/float.ts";
import { CRIMSON, accent } from "../_shared/glyphs.ts";
import { fit, oc } from "../_shared/opencode.ts";
import { registerLeader } from "../_shared/leader.ts";
import { rawKeys } from "../_shared/keys.ts";

const POLL_MS = Number(process.env.PI_FLOAT_POLL_MS ?? "120") || 120;
const RESIZE_MS = 150;
/** Keystroke coalescing window: long enough to batch a fast burst, short enough to feel instant. */
const KEY_FLUSH_MS = 6;
/** The app needs a moment to redraw after a key, so the frame is read again here. */
const KEY_ECHO_MS = 10;
/**
 * Pi re-renders the whole layout tree (chat, rail, sidebar, editor) whenever
 * `requestRender()` is called with `contentChanged`. The window only changes
 * *inside* itself, so it asks for a view frame instead and composites the new
 * overlay lines over the cached tree — an idle lazygit spinner used to burn a
 * full chat re-render ~7×/s. Every Nth frame is a hard render as insurance in
 * case a future pi version starts caching overlay output too.
 */
const SOFT_FRAME_LIMIT = 40;
/**
 * Frames per window are capped here. Holding `j` in lazygit changes the whole
 * diff pane, so an uncapped window would push ~19 KB per keystroke into the
 * terminal; the newest capture is painted at most every `MIN_PAINT_MS` instead.
 * A single keystroke still paints at once — the cap only bites during bursts.
 */
const MIN_PAINT_MS = 55;
const FORCE_FULL_RENDER = ["1", "on", "yes", "true"].includes(
  (process.env.PI_FLOAT_FULL_RENDER ?? "").toLowerCase(),
);
const OFF = ["0", "off", "no", "false"];
const DISABLED = OFF.includes((process.env.PI_FLOAT ?? "").toLowerCase());

/** tmux binary (`PI_FLOAT_TMUX` override), or undefined when not installed. */
function tmuxBinary(): string | undefined {
  return which(process.env[FLOAT_TMUX_ENV] ?? "tmux", process.env.PATH ?? "");
}

function socket(): string {
  return process.env.PI_FLOAT_SOCKET ?? FLOAT_SOCKET;
}

/** Sessions this process spawned; killed on close and on session shutdown. */
const liveSessions = new Set<string>();
let windowSeq = 0;

function kill(session: string): void {
  if (!liveSessions.has(session)) return;
  liveSessions.delete(session);
  const tmux = tmuxBinary();
  if (!tmux) return;
  try {
    execFileSync(tmux, [...tmuxPrefix(socket()), ...killSessionArgs(session)], {
      stdio: "ignore",
      timeout: 2000,
    });
  } catch {
    // the app already exited, or the server is gone — nothing to clean
  }
}

/** Reap sessions left behind by a pi process that crashed or was SIGKILLed. */
function cleanStaleSessions(): void {
  if (OFF.includes((process.env.PI_FLOAT_CLEANUP ?? "").toLowerCase())) return;
  const tmux = tmuxBinary();
  if (!tmux) return;
  let names: string[] = [];
  try {
    const out = execFileSync(
      tmux,
      [...tmuxPrefix(socket()), "list-sessions", "-F", "#{session_name}"],
      { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] },
    );
    names = out.split("\n").map((line) => line.trim()).filter(Boolean);
  } catch {
    return; // no server yet
  }
  const isAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  for (const name of staleSessions(names, isAlive, process.pid)) {
    try {
      execFileSync(tmux, [...tmuxPrefix(socket()), ...killSessionArgs(name)], {
        stdio: "ignore",
        timeout: 2000,
      });
    } catch {
      // ignore
    }
  }
}

interface WindowRun {
  app: FloatApp;
  bin: string;
  name: string;
  args: string[];
  cwd: string;
  session: string;
  cols: number;
  rows: number;
}

type Status = "starting" | "live" | "exited";

/**
 * The live overlay: draw the pane, forward keys, poll the capture.
 *
 * Two performance rules keep typing responsive:
 *   - the pane is parsed and sized once per *capture*, not per render — pi calls
 *     `render()` on every frame, and a 36-row `sanitizeLine`/`fit` pass there
 *     cost ~3.5 ms of synchronous JS per frame;
 *   - a frame is only requested when the pane text, the cursor or the status
 *     actually changed, so an idle window costs nothing;
 *   - keystrokes are coalesced for a few milliseconds and flushed together with
 *     the capture (`send-keys … ; capture-pane …`), so the reply to a key rides
 *     the same tmux round trip instead of waiting for the next poll.
 */
function floatWindow(run: WindowRun) {
  return (tui: TUI, theme: Theme, _keybindings: unknown, done: () => void) => {
    const tmux = tmuxBinary();
    let status: Status = "starting";
    let raw = "";
    let cursor: PaneCursor | undefined;
    let geom = floatGeometry(
      tui.terminal?.columns ?? process.stdout.columns ?? 120,
      tui.terminal?.rows ?? process.stdout.rows ?? 32,
    );

    // Parsed pane lines, exactly `geom.paneCols` wide, rebuilt on capture.
    let body: string[] = [];
    let bodyWidth = -1;
    let bodyRows = -1;

    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let echoTimer: ReturnType<typeof setTimeout> | undefined;
    let paintTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingKeys = "";
    let flushing = false;
    let lastPaintAt = 0;
    let capturing = false;
    let closed = false;
    // Capture results can land out of order (`send-keys …; capture` races the
    // poll): only the newest frame is applied.
    let request = 0;
    let applied = 0;

    let softFrames = 0;

    /** Frame request for a change that only touches the overlay. */
    const repaint = (hard = false): void => {
      const view = tui as unknown as { requestViewRender?: () => void };
      if (!hard && !FORCE_FULL_RENDER && typeof view.requestViewRender === "function") {
        softFrames += 1;
        if (softFrames < SOFT_FRAME_LIMIT) {
          view.requestViewRender();
          return;
        }
      }
      softFrames = 0;
      tui.requestRender();
    };

    /** Paint now, or soon: coalesce frames so a key burst cannot flood the terminal. */
    const schedule = (hard = false): void => {
      if (closed) return;
      const wait = hard ? 0 : MIN_PAINT_MS - (Date.now() - lastPaintAt);
      if (wait <= 0) {
        if (paintTimer) {
          clearTimeout(paintTimer);
          paintTimer = undefined;
        }
        lastPaintAt = Date.now();
        repaint(hard);
        return;
      }
      if (paintTimer) return;
      paintTimer = setTimeout(() => {
        paintTimer = undefined;
        lastPaintAt = Date.now();
        repaint(false);
      }, wait);
    };

    const invalidate = () => {
      bodyWidth = -1;
      bodyRows = -1;
    };

    const sameCursor = (a: PaneCursor | undefined, b: PaneCursor | undefined): boolean =>
      a === b || (a !== undefined && b !== undefined && a.x === b.x && a.y === b.y && a.visible === b.visible);

    const apply = (error: Error | null, stdout: string): void => {
      if (closed) return;
      if (error) {
        // A timeout is not an exit: only a missing session drops the frame.
        execFile(tmux ?? "tmux", [...tmuxPrefix(socket()), ...hasSessionArgs(run.session)], (gone) => {
          if (closed || !gone || status === "exited") return;
          status = "exited";
          raw = "";
          cursor = undefined;
          invalidate();
          schedule(true);
        });
        return;
      }
      const captured = splitCapture(stdout);
      if (status === "live" && captured.text === raw && sameCursor(cursor, captured.cursor)) {
        return; // identical frame: no render, no work for pi
      }
      raw = captured.text;
      cursor = captured.cursor;
      status = "live";
      invalidate();
      schedule();
    };

    const capture = () => {
      if (capturing || closed || !tmux) return;
      capturing = true;
      const id = (request += 1);
      execFile(
        tmux,
        [...tmuxPrefix(socket()), ...captureArgs(run.session)],
        { encoding: "utf8", timeout: 2000, maxBuffer: 8 * 1024 * 1024 },
        (error, stdout) => {
          capturing = false;
          if (error === null) {
            if (id < applied) return;
            applied = id;
          }
          apply(error, stdout);
        },
      );
    };

    /** Read the frame again shortly after a keystroke: the app redraws lazily. */
    const echo = (): void => {
      if (echoTimer || closed) return;
      echoTimer = setTimeout(() => {
        echoTimer = undefined;
        capture();
      }, KEY_ECHO_MS);
    };

    /** Flush the coalesced keystrokes and read the frame they produced. */
    const flushKeys = (): void => {
      flushTimer = undefined;
      if (closed || !tmux) return;
      if (flushing) return; // the in-flight flush picks up `pendingKeys` when it lands
      const keys = pendingKeys;
      if (!keys) return;
      pendingKeys = "";
      flushing = true;
      const args = sendAndCaptureArgs(run.session, keys);
      if (!args) return;
      const id = (request += 1);
      execFile(
        tmux,
        [...tmuxPrefix(socket()), ...args],
        { encoding: "utf8", timeout: 4000, maxBuffer: 8 * 1024 * 1024 },
        (error, stdout) => {
          flushing = false;
          if (error === null) {
            if (id >= applied) {
              applied = id;
              apply(error, stdout);
            }
          } else {
            apply(error, stdout);
          }
          if (pendingKeys) {
            // Keys typed while this round trip was in flight go together.
            flushTimer = setTimeout(flushKeys, KEY_FLUSH_MS);
            return;
          }
          // `capture-pane` right after `send-keys` usually still shows the
          // pre-key screen; the echo is what makes typing feel immediate.
          echo();
        },
      );
    };

    const resize = () => {
      if (resizeTimer || closed) return;
      resizeTimer = setTimeout(() => {
        resizeTimer = undefined;
        if (closed) return;
        invalidate();
        if (tmux) {
          execFile(
            tmux,
            [...tmuxPrefix(socket()), ...resizeArgs(run.session, geom.paneCols, geom.paneRows)],
            { timeout: 2000 },
            () => capture(),
          );
        }
        // Draw the new geometry immediately, then let the pane catch up.
        repaint(true);
      }, RESIZE_MS);
    };

    const close = () => {
      if (closed) return;
      closed = true;
      if (pollTimer) clearInterval(pollTimer);
      if (resizeTimer) clearTimeout(resizeTimer);
      if (flushTimer) clearTimeout(flushTimer);
      if (echoTimer) clearTimeout(echoTimer);
      if (paintTimer) clearTimeout(paintTimer);
      rawKeys(false);
      kill(run.session);
      done();
    };

    rawKeys(true);
    pollTimer = setInterval(capture, POLL_MS);
    (pollTimer as unknown as { unref?: () => void }).unref?.();
    setTimeout(capture, 0);

    // `lazygit` when the binary is the app; `nvim · vim` when the chain fell back.
    const title = run.name === run.app.title ? run.app.title : `${run.app.title} · ${run.name}`;
    const hint = (state: Status): string => {
      if (state === "starting") return `${run.bin} · ctrl+q close`;
      if (state === "exited") return `${run.app.title} exited · ctrl+q closes`;
      return "ctrl+q close";
    };

    /** Pane text → exactly `innerW`×`paneRows` lines, parsed once. */
    const bodyFor = (innerW: number): string[] => {
      if (bodyWidth === innerW && bodyRows === geom.paneRows && body.length === geom.paneRows) {
        return body;
      }
      const pane = captureFrame(raw, innerW, geom.paneRows);
      const blank = pane.every((line) => line.trim() === "");
      const lines =
        status === "starting" && blank
          ? [theme.fg("dim", `starting ${run.app.title} · ${run.bin}`)]
          : status === "exited"
            ? [theme.fg("dim", `${run.app.title} exited`)]
            : pane;
      // nvim leaves the cursor to the terminal, so the pane cursor tmux
      // reports is painted back as a reverse-video cell.
      if (status === "live" && cursor?.visible && cursor.y < lines.length) {
        lines[cursor.y] = paintCursor(lines[cursor.y] ?? "", cursor.x);
      }
      // A window never shrinks to the message: the frame keeps its height in
      // `starting` and `exited` too, so it does not jump on screen.
      while (lines.length < geom.paneRows) lines.push("");
      body = lines.slice(0, geom.paneRows).map((line) => fit(line, innerW));
      bodyWidth = innerW;
      bodyRows = geom.paneRows;
      return body;
    };

    return {
      render(width: number): string[] {
        const next = floatGeometry(
          tui.terminal?.columns ?? process.stdout.columns ?? 120,
          tui.terminal?.rows ?? process.stdout.rows ?? 32,
        );
        if (next.paneCols !== geom.paneCols || next.paneRows !== geom.paneRows) {
          geom = next;
          resize();
        }

        const frameW = Math.max(4, Math.min(width, geom.cols));
        const innerW = frameW - 2;
        const border = (value: string) => theme.style(value, { fg: CRIMSON });
        const rule = (left: string, label: string, right: string): string => {
          const text = truncateToWidth(label, Math.max(1, innerW - 2), "…", true);
          const room = Math.max(0, innerW - visibleWidth(text));
          return `${border(left)}${text}${border("─".repeat(room))}${border(right)}`;
        };

        const lines = bodyFor(innerW);
        const out: string[] = [rule("╭", `─ ${accent(theme, title)} `, "╮")];
        for (const line of lines) out.push(`${border("│")}${line}${border("│")}`);
        out.push(rule("╰", `─ ${theme.style(hint(status), { fg: oc("muted") })} `, "╯"));
        return out;
      },

      handleInput(data: string): void {
        if (matchesKey(data, "ctrl+q")) {
          close();
          return;
        }
        if (status === "exited") {
          if (matchesKey(data, Key.escape) || matchesKey(data, Key.enter)) close();
          return;
        }
        pendingKeys += data;
        if (!flushTimer && !flushing) flushTimer = setTimeout(flushKeys, KEY_FLUSH_MS);
      },

      invalidate,

      dispose() {
        close();
      },
    };
  };
}

/** No-tmux path: give the terminal to the app and take it back when it exits. */
async function handoff(run: Omit<WindowRun, "session" | "cols" | "rows">): Promise<void> {
  await new Promise<void>((resolve) => {
    const child = spawn(run.bin, run.args, { cwd: run.cwd, stdio: "inherit" });
    child.on("error", () => resolve());
    child.on("exit", () => resolve());
  });
}

async function openApp(ctx: ExtensionContext, app: FloatApp, target?: string): Promise<void> {
  if (DISABLED) {
    ctx.ui.notify("pi-float is disabled (PI_FLOAT=0)", "warning");
    return;
  }
  if (ctx.mode !== "tui" || !ctx.hasUI) {
    ctx.ui.notify(`pi-float needs the TUI; run ${app.binary} in a terminal instead`, "warning");
    return;
  }

  const plan = planApp(app);
  if (!plan.ok || !plan.bin) {
    ctx.ui.notify(
      `${plan.reason} — install ${plan.install} or point ${app.env} at an existing binary`,
      "error",
    );
    return;
  }

  const cwd = ctx.sessionManager.getCwd() ?? process.cwd();
  const args = app.id === "lazygit" ? (target ? ["-p", target] : []) : target ? [target] : [];
  const tmux = tmuxBinary();
  const geometry = floatGeometry(process.stdout.columns ?? 120, process.stdout.rows ?? 32);

  if (!tmux || !geometry.fits) {
    ctx.ui.notify(
      !tmux
        ? `${app.title}: tmux not found — opening in the terminal (install pkgs.tmux for a window)`
        : `${app.title}: terminal too small for a window — opening in the terminal`,
      "warning",
    );
    await ctx.ui.custom<void>((tui, _theme, _keybindings, done) => {
      void (async () => {
        // Let the current input event settle before the TUI releases the tty.
        await new Promise((resolve) => setTimeout(resolve, 20));
        tui.stop();
        try {
          await handoff({ app, bin: plan.bin!, name: plan.name!, args, cwd });
        } finally {
          tui.start();
          tui.requestRender(true);
        }
        done();
      })();
      return { render: () => [], handleInput() {}, invalidate() {} };
    });
    return;
  }

  windowSeq += 1;
  const session = sessionName(app.id, process.pid, windowSeq);
  const sessionArgs = newSessionArgs({
    session,
    bin: plan.bin,
    args,
    cwd,
    cols: geometry.paneCols,
    rows: geometry.paneRows,
  });

  try {
    execFileSync(tmux, [...tmuxPrefix(socket()), ...sessionArgs], {
      timeout: 4000,
      stdio: ["ignore", "ignore", "pipe"],
      encoding: "utf8",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(`${app.title}: tmux could not start — ${message}`, "error");
    return;
  }
  liveSessions.add(session);

  await ctx.ui.custom<void>(
    floatWindow({
      app,
      bin: plan.bin,
      name: plan.name ?? app.binary,
      args,
      cwd,
      session,
      cols: geometry.paneCols,
      rows: geometry.paneRows,
    }),
    {
      overlay: true,
      overlayOptions: () => {
        const g = floatGeometry(process.stdout.columns ?? 120, process.stdout.rows ?? 32);
        return { anchor: "center", width: g.cols, maxHeight: g.rows };
      },
      // OSC 7501: the tab says pi waits for the user, not that it is working.
      blocked: { kind: "question", message: `${app.title} · ctrl+q close` },
    },
  );
}

async function floatStatus(ctx: ExtensionContext): Promise<void> {
  const tmux = tmuxBinary();
  const rows = ["float window", ""];
  rows.push(`tmux    ${tmux ? "ok" : "missing · window falls back to the terminal"}`);
  for (const id of ["lazygit", "nvim"] as FloatAppId[]) {
    const app = FLOAT_APPS[id];
    const plan = planApp(app);
    rows.push(`${app.title.padEnd(7)} ${plan.ok ? plan.name : `missing · ${plan.install}`}`);
  }
  rows.push("");
  rows.push("/lazygit · /lg · leader w g");
  rows.push("/nvim [path] · /vim · leader w e");
  rows.push("keys go to the app · ctrl+q closes the window");

  if (ctx.mode !== "tui" || !ctx.hasUI) {
    ctx.ui.notify(rows.filter(Boolean).join(" · "), "info");
    return;
  }

  await ctx.ui.custom<void>(
    (_tui, theme, _keybindings, done) => {
      let cachedWidth: number | undefined;
      let cachedLines: string[] | undefined;
      const invalidate = () => {
        cachedWidth = undefined;
        cachedLines = undefined;
      };
      return {
        render(width: number): string[] {
          if (cachedLines && cachedWidth === width) return cachedLines;
          const innerW = Math.max(1, width - 2);
          const border = (value: string) => theme.style(value, { fg: CRIMSON });
          const rule = (left: string, right: string) =>
            `${border(left)}${border("─".repeat(innerW))}${border(right)}`;
          cachedWidth = width;
          cachedLines = [
            rule("╭", "╮"),
            ...rows.map(
              (line) => `${border("│")}${fit(theme.fg("text", line), innerW)}${border("│")}`,
            ),
            rule("╰", "╯"),
          ];
          return cachedLines;
        },
        handleInput(data: string): void {
          if (
            matchesKey(data, Key.escape) ||
            matchesKey(data, "q") ||
            matchesKey(data, "ctrl+q")
          ) {
            done();
          }
        },
        invalidate,
      };
    },
    {
      overlay: true,
      overlayOptions: { anchor: "center", width: "56%", maxHeight: "70%" },
      blocked: { kind: "question", message: "float window status" },
    },
  );
}

export default function (pi: ExtensionAPI): void {
  cleanStaleSessions();

  const commands: Array<{
    name: string;
    description: string;
    handler: (args: string, ctx: ExtensionContext) => void | Promise<void>;
  }> = [
    {
      name: "lazygit",
      description: "Open lazygit in a near-fullscreen floating window",
      handler: (_args, ctx) => openApp(ctx, FLOAT_APPS.lazygit),
    },
    {
      name: "lg",
      description: "Alias for /lazygit",
      handler: (_args, ctx) => openApp(ctx, FLOAT_APPS.lazygit),
    },
    {
      name: "nvim",
      description: "Open nvim in a near-fullscreen floating window: /nvim [path]",
      handler: (args, ctx) => openApp(ctx, FLOAT_APPS.nvim, args.trim() || undefined),
    },
    {
      name: "vim",
      description: "Alias for /nvim",
      handler: (args, ctx) => openApp(ctx, FLOAT_APPS.nvim, args.trim() || undefined),
    },
    {
      name: "float",
      description: "Show the floating-window status: lazygit, nvim, tmux",
      handler: (_args, ctx) => floatStatus(ctx),
    },
  ];

  for (const command of commands) {
    pi.registerCommand(command.name, {
      description: command.description,
      handler: async (args, ctx) => {
        await command.handler(args, ctx);
      },
    });
  }

  registerLeader({
    keys: "w g",
    label: "lazygit (floating window)",
    run: (ctx) => openApp(ctx, FLOAT_APPS.lazygit),
  });
  registerLeader({
    keys: "w e",
    label: "nvim (floating window)",
    run: (ctx) => openApp(ctx, FLOAT_APPS.nvim),
  });

  pi.on("session_shutdown", () => {
    for (const session of [...liveSessions]) kill(session);
  });
}
