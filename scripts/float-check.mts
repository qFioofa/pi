#!/usr/bin/env node
/**
 * Invariants for the floating lazygit / nvim window (`extensions/pi-float`).
 *
 *   node scripts/float-check.mts          # pure logic + the extension contract
 *   node scripts/float-check.mts --live   # also drive a real tmux session
 *
 * The window is a tmux relay, so the contract worth testing is: which binary
 * wins (and what happens when none does), how a terminal becomes an overlay
 * and a pane, whether captured escapes survive the trip into pi's renderer, and
 * that a keystroke is bytes and not a key name. `--live` proves the same argv
 * against real tmux: capture, resize, send-keys, kill.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
  FLOAT_APPS,
  captureArgs,
  captureFrame,
  floatGeometry,
  keyHexes,
  killSessionArgs,
  newSessionArgs,
  paintCursor,
  planApp,
  quoteArg,
  resolveApp,
  sanitizeLine,
  sendAndCaptureArgs,
  sendKeysArgs,
  sessionName,
  splitCapture,
  shellCommand,
  staleSessions,
  tmuxPrefix,
  which,
} from "../src/agent/extensions/_shared/float.ts";
import { arrowAlias, rawKeys, rawKeysActive } from "../src/agent/extensions/_shared/keys.ts";
import { leaderActions } from "../src/agent/extensions/_shared/leader.ts";
import piFloat from "../src/agent/extensions/pi-float/index.ts";

const live = process.argv.slice(2).includes("--live");
const e2e = process.argv.slice(2).includes("--e2e");
const base = mkdtempSync(join(tmpdir(), "pi-float-check-"));
const binDir = join(base, "bin");
mkdirSync(binDir, { recursive: true });

let failures = 0;
let checks = 0;

function expect(condition: boolean, message: string): void {
  checks += 1;
  if (!condition) {
    failures += 1;
    console.error(`FAIL ${message}`);
  }
}

function expectEqual<T>(actual: T, expected: T, message: string): void {
  expect(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${message} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
}

/** A fake executable on a private PATH, so the binary chain is deterministic. */
function fakeBin(name: string): string {
  const path = join(binDir, name);
  writeFileSync(path, "#!/bin/sh\nexit 0\n");
  chmodSync(path, 0o755);
  return path;
}

// --- binary lookup -------------------------------------------------------
const vimPath = fakeBin("vim");
const viPath = fakeBin("vi");
const nvimPath = fakeBin("nvim");
const editorPath = fakeBin("myeditor");

expect(which("vim", binDir) === vimPath, "which finds a file on PATH");
expect(which("nope", binDir) === undefined, "which misses an absent name");
expect(which(vimPath, "") === vimPath, "an absolute path is checked directly");
expect(which("vim", `${join(base, "empty")}:${binDir}`) === vimPath, "empty PATH entries are skipped");

const nvimApp = FLOAT_APPS.nvim;
const found = resolveApp(nvimApp, { PATH: binDir }, binDir);
expect("bin" in found && found.bin === nvimPath, "nvim wins when installed");
expectEqual("tried" in found ? found.tried : [], ["nvim"], "the chain stops at the first hit");
expect("bin" in found && found.name === "nvim", "the hit is reported by its candidate name");

const withoutNvim = resolveApp(nvimApp, { PATH: binDir, EDITOR: "myeditor" }, binDir);
expect(
  "bin" in withoutNvim && withoutNvim.bin === nvimPath,
  "nvim on PATH wins over $EDITOR",
);

rmSync(nvimPath);
const viaEditor = resolveApp(nvimApp, { PATH: binDir, EDITOR: "myeditor" }, binDir);
expect(
  "bin" in viaEditor && viaEditor.bin === editorPath && viaEditor.name === "$EDITOR",
  "$EDITOR is the next candidate after nvim",
);

const viaVisual = resolveApp(nvimApp, { PATH: binDir, VISUAL: "myeditor -f" }, binDir);
expect(
  "bin" in viaVisual && viaVisual.bin === editorPath && viaVisual.name === "$VISUAL",
  "$VISUAL wins over $EDITOR and keeps working when it carries arguments",
);
rmSync(editorPath);

const viaVim = resolveApp(nvimApp, { PATH: binDir }, binDir);
expect("bin" in viaVim && viaVim.bin === vimPath && viaVim.name === "vim", "vim follows $EDITOR");
rmSync(vimPath);
const viaVi = resolveApp(nvimApp, { PATH: binDir }, binDir);
expect("bin" in viaVi && viaVi.bin === viPath && viaVi.name === "vi", "vi is the last editor");

const nothing = resolveApp(nvimApp, { PATH: join(base, "empty") }, join(base, "empty"));
expect(!("bin" in nothing) && nothing.tried.length >= 3, "a miss reports every candidate it tried");
expect(/pkgs\.neovim/.test(planApp(nvimApp, { PATH: "" }).install ?? ""), "the miss names the nix package");

const lazy = resolveApp(FLOAT_APPS.lazygit, { PATH: binDir }, binDir);
expect(!("bin" in lazy), "lazygit has no fallback chain — it is the only git TUI");
expect(!planApp(FLOAT_APPS.lazygit, { PATH: binDir }).ok, "a missing lazygit is a hard miss");

fakeBin("lazygit");
const customLazygit = join(base, "custom-lazygit");
writeFileSync(customLazygit, "#!/bin/sh\nexit 0\n");
chmodSync(customLazygit, 0o755);
const override = resolveApp(
  FLOAT_APPS.lazygit,
  { PATH: binDir, PI_LAZYGIT: customLazygit },
  binDir,
);
expect(
  "bin" in override && override.bin === customLazygit,
  "PI_LAZYGIT overrides the PATH lookup",
);
const badOverride = resolveApp(
  FLOAT_APPS.lazygit,
  { PATH: binDir, PI_LAZYGIT: join(base, "missing") },
  binDir,
);
expect(
  "bin" in badOverride && badOverride.name === "lazygit",
  "a missing override falls through to the real binary",
);
rmSync(join(binDir, "lazygit"));

// --- geometry ------------------------------------------------------------
const big = floatGeometry(120, 40);
expectEqual([big.cols, big.rows, big.paneCols, big.paneRows], [118, 38, 116, 36], "120x40 → 116x36 pane");
expect(big.fits, "a normal terminal fits");
expectEqual([big.left, big.top], [1, 1], "the frame is centred with a one-cell margin");

const odd = floatGeometry(101, 31);
expectEqual([odd.cols, odd.rows], [99, 29], "odd sizes lose two cells, not three");
expectEqual([odd.left, odd.top], [1, 1], "odd margins stay even");

const tiny = floatGeometry(20, 6);
expect(!tiny.fits, "a tiny terminal does not fit a window");
expect(tiny.paneCols === 18 && tiny.paneRows === 4, "a tiny terminal still yields a valid pane");

const flush = floatGeometry(26, 8);
expect(flush.cols <= 26 && flush.rows <= 8, "geometry never exceeds the terminal");

// --- tmux argv -----------------------------------------------------------
expectEqual(quoteArg("plain"), "'plain'", "a simple word is single-quoted");
expectEqual(quoteArg("it's"), "'it'\\''s'", "an embedded quote is escaped");
expectEqual(
  shellCommand("nvim", ["/tmp/my project/a.rb"]),
  "'nvim' '/tmp/my project/a.rb'",
  "tmux gets one shell-ready command string",
);

const prefix = tmuxPrefix("pi-test");
expectEqual(prefix.slice(0, 4), ["-L", "pi-test", "-f", "/dev/null"], "the relay server is private");

const argv = newSessionArgs({
  session: "pi-float-1-1-nvim",
  bin: "nvim",
  args: ["a.rb"],
  cwd: "/tmp/my project",
  cols: 80,
  rows: 24,
});
expectEqual(
  argv,
  [
    "new-session", "-d", "-s", "pi-float-1-1-nvim",
    "-c", "/tmp/my project", "-x", "80", "-y", "24",
    "'nvim' 'a.rb'",
  ],
  "new-session carries the pane size and the cwd",
);
const capture = captureArgs("s");
expect(
  capture.slice(0, 5).join(" ") === "capture-pane -p -e -t s" && !capture.includes("-J"),
  "capture keeps escapes and physical rows, not joined lines",
);
expect(
  capture.includes(";") && capture.includes("display") && capture.some((arg) => arg.includes("#{cursor_x}")),
  "one tmux call returns the pane and its cursor",
);
expectEqual(killSessionArgs("s"), ["kill-session", "-t", "s"], "kill targets the session");

expectEqual(sessionName("nvim", 42, 3), "pi-float-42-3-nvim", "session names are pid-scoped");
const stale = staleSessions(
  [
    "pi-float-42-1-nvim", // own pid
    "pi-float-999999-1-lazygit", // dead pid
    "user-session", // not ours
    "pi-float-999999-2-vim", // unknown app
  ],
  (pid) => pid !== 999999,
  42,
);
expectEqual(stale, ["pi-float-999999-1-lazygit"], "only dead pi-float sessions are reaped");

// --- keystrokes ----------------------------------------------------------
expectEqual(keyHexes("a"), ["61"], "a letter is one byte");
expectEqual(keyHexes("\x1b[A"), ["1b", "5b", "41"], "an arrow is three bytes");
expectEqual(keyHexes("п"), ["d0", "bf"], "cyrillic is UTF-8, not a codepoint");
expectEqual(keyHexes(""), [], "an empty key is nothing");
expectEqual(
  sendKeysArgs("s", "\r"),
  ["send-keys", "-H", "-t", "s", "0d"],
  "enter is the CR byte, not the key name Enter",
);
expect(sendKeysArgs("s", "") === undefined, "no bytes, no tmux call");

// One tmux call per keystroke burst: the key and the frame it produces.
const keystroke = sendAndCaptureArgs("s", "j") ?? [];
expect(
  keystroke.slice(0, 5).join(" ") === "send-keys -H -t s 6a" &&
    keystroke.includes(";") &&
    keystroke.includes("capture-pane"),
  "a keystroke and its capture ride one tmux call",
);

rawKeys(false);
expect(arrowAlias("\x0b") === "\x1b[A", "ctrl+k is an arrow in the chat");
rawKeys(true);
expect(arrowAlias("\x0b") === undefined, "ctrl+k reaches the app inside a float window");
expect(arrowAlias("\x0a") === undefined, "ctrl+j reaches the app inside a float window");
rawKeys(false);

// --- capture cleanup -----------------------------------------------------
expectEqual(
  sanitizeLine("\x1b[31mred\x1b[0m"),
  "\x1b[31mred\x1b[0m",
  "SGR survives",
);
expectEqual(sanitizeLine("a\x1b[2Kb"), "ab", "a cursor move is not an attribute");
expectEqual(
  sanitizeLine("x\x1b]8;;https://example.com\x07link\x1b]8;;\x07y"),
  "xlinky",
  "an OSC hyperlink is stripped, its text stays",
);
expectEqual(sanitizeLine("\x1b[?25lhidden"), "hidden", "a private mode change is stripped");
expectEqual(sanitizeLine("plain"), "plain", "plain text is untouched");

const captured = "\x1b[32mgreen\x1b[0m\n\n\n";
const frame = captureFrame(captured, 10, 4);
expectEqual(frame.length, 4, "a frame is exactly as tall as the pane");
expectEqual(visibleWidth(frame[0] ?? ""), 10, "a row is exactly as wide as the pane");
expect(frame.every((line) => visibleWidth(line) === 10), "padding keeps every row aligned");
expect((frame[0] ?? "").includes("\x1b[32m"), "colour survives the frame");
expectEqual(captureFrame("", 6, 2), ["      ", "      "], "an empty capture is blank rows");

const wide = captureFrame("漢字 wide 漢字", 6, 1)[0] ?? "";
expect(visibleWidth(wide) === 6, "wide characters are clipped by display columns");
expect(
  !wide.replace(/\x1b\[[0-9;]*m/g, "").includes("\x1b"),
  "clipping keeps only SGR escapes",
);

const overLong = captureFrame(`\x1b[41m${"x".repeat(40)}\x1b[0m`, 8, 1)[0] ?? "";
expect(visibleWidth(overLong) === 8, "an over-long row is clipped");
expect(overLong.includes("\x1b[41m"), "clipping keeps the leading attribute");

// --- cursor --------------------------------------------------------------
// nvim does not paint its own cursor, so the window restores the pane cursor
// tmux reports; the combined capture carries it on the last line.
const combined = "abc\n\n\n\n2,1,1";
const split = splitCapture(combined);
expectEqual(split.cursor, { x: 2, y: 1, visible: true }, "the cursor line is parsed off the capture");
expectEqual(split.text, "abc\n\n\n", "the cursor line is not pane text");
expect(splitCapture("plain\ntext").cursor === undefined, "a capture without a cursor stays untouched");
expect(captureFrame(combined, 3, 4).length === 4, "a combined capture still maps onto the pane height");

expectEqual(paintCursor("abc", 1), "a\x1b[7mb\x1b[27mc", "the cursor cell is reverse video");
expect(visibleWidth(paintCursor("abc", 1)) === 3, "painting keeps the row width");
expectEqual(paintCursor("abc", 9), "abc", "a cursor past the row is not painted");
expectEqual(paintCursor("abc", -1), "abc", "a negative cursor is ignored");
expect(
  visibleWidth(paintCursor("\x1b[41mabc\x1b[0m", 0)) === 3,
  "painting inside a styled row keeps its width",
);

// --- extension contract --------------------------------------------------
// The window is for the human: it registers commands, never a tool, so the
// model cannot use nvim to write past the sandbox.
const commands = new Map<string, unknown>();
const tools: string[] = [];
const events: string[] = [];
process.env.PI_FLOAT_CLEANUP = "0";
process.env.PI_FLOAT_SOCKET = "pi-float-check";
piFloat({
  on: (name: string, handler: (event: unknown, context: unknown) => unknown) => {
    void handler;
    events.push(name);
    return () => {};
  },
  registerCommand: (name: string, options: unknown) => {
    commands.set(name, options);
  },
  registerTool: (tool: { name?: string }) => {
    tools.push(tool.name ?? "?");
  },
} as unknown as Parameters<typeof piFloat>[0]);

for (const name of ["lazygit", "lg", "nvim", "vim", "float"]) {
  expect(commands.has(name), `/${name} is registered`);
}
expect(tools.length === 0, "pi-float registers no tool (human window)");
expect(events.includes("session_shutdown"), "sessions are cleaned on shutdown");

const leaderKeys = leaderActions().map((action) => action.keys);
expect(leaderKeys.includes("wg"), "leader w g opens lazygit");
expect(leaderKeys.includes("we"), "leader w e opens nvim");

// --- live tmux round trip ------------------------------------------------
if (live) {
  const tmux = which("tmux", process.env.PATH ?? "");
  if (!tmux) {
    console.log("skip live: tmux not installed");
  } else {
    const socket = `pi-float-check-${process.pid}`;
    const session = "pi-float-0-0-lazygit";
    const run = (...args: string[]) => execFileSync(tmux, [...tmuxPrefix(socket), ...args], { encoding: "utf8" });
    const cleanup = () => {
      try {
        run(...killSessionArgs(session));
      } catch {
        // already gone
      }
      try {
        execFileSync(tmux, [...tmuxPrefix(socket), "kill-server"], { stdio: "ignore" });
      } catch {
        // already gone
      }
    };
    try {
      run(
        ...newSessionArgs({
          session,
          bin: "sh",
          args: ["-c", "printf 'hello\\n\\033[31mred\\033[0m\\n'; sleep 30"],
          cwd: base,
          cols: 40,
          rows: 8,
        }),
      );
      const text = run(...captureArgs(session));
      const live1 = captureFrame(text, 40, 8);
      expect(live1.length === 8 && visibleWidth(live1[0] ?? "") === 40, "live capture maps onto the frame");

      // tmux returns as soon as the session exists; give the pane a moment to
      // draw instead of asserting against an empty first capture.
      let drawn = live1;
      for (let attempt = 0; attempt < 40 && !drawn[0]?.includes("hello"); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        drawn = captureFrame(run(...captureArgs(session)), 40, 8);
      }
      expect((drawn[0] ?? "").includes("hello"), "live capture carries the app text");
      expect((drawn[1] ?? "").includes("\x1b[31m"), "live capture carries the app colour");

      execFileSync(tmux, [...tmuxPrefix(socket), "resize-window", "-t", session, "-x", "50", "-y", "10"]);
      const wide2 = run(...captureArgs(session));
      const live2 = captureFrame(wide2, 50, 10);
      expect(live2.length === 10 && visibleWidth(live2[0] ?? "") === 50, "resize reflows the pane");

      run(...(sendKeysArgs(session, "q") ?? []));
      const after = captureFrame(run(...captureArgs(session)), 50, 10);
      expect(after.length === 10, "send-keys leaves the pane alive");
    } finally {
      cleanup();
    }
  }
}

/**
 * `--e2e`: drive the real overlay with a fake TUI — the factory, the render,
 * keystrokes and the cleanup that a headless `--live` run cannot reach. Skipped
 * when lazygit or tmux is not installed.
 */
async function runE2E(): Promise<void> {
  const tmux = which("tmux", process.env.PATH ?? "");
  const lazygit = which("lazygit", process.env.PATH ?? "");
  if (!tmux || !lazygit) {
    console.log("skip e2e: tmux or lazygit is not installed");
    return;
  }

  const socket = `pi-float-e2e-${process.pid}`;
  process.env.PI_FLOAT_SOCKET = socket;
  process.env.PI_FLOAT_CLEANUP = "0";
  process.env.PI_LAZYGIT = lazygit;
  process.env.PI_FLOAT_POLL_MS = "60";

  const registered = new Map<
    string,
    (args: string, ctx: unknown) => Promise<void>
  >();
  piFloat({
    on: () => () => {},
    registerCommand: (
      name: string,
      options: { handler: (args: string, ctx: unknown) => Promise<void> },
    ) => {
      registered.set(name, options.handler);
    },
    registerTool: () => {},
  } as unknown as Parameters<typeof piFloat>[0]);

  const cols = process.stdout.columns ?? 120;
  const rows = process.stdout.rows ?? 32;
  const geometry = floatGeometry(cols, rows);
  const notes: string[] = [];
  const theme = {
    fg: (_color: string, text: string) => text,
    style: (text: string, _style: unknown) => text,
  };
  const tmuxRun = (...args: string[]) =>
    execFileSync(tmux, [...tmuxPrefix(socket), ...args], {
      encoding: "utf8",
      // A closed server is an expected answer here, not noise on stderr.
      stdio: ["ignore", "pipe", "ignore"],
    });
  const sessionNames = (): string[] => {
    try {
      return tmuxRun("list-sessions", "-F", "#{session_name}")
        .split("\n")
        .map((name) => name.trim())
        .filter((name) => name.startsWith("pi-float-"));
    } catch {
      return []; // the server exits when the last window does
    }
  };

  let component: { render(width: number): string[]; handleInput(data: string): void } | undefined;
  let finish: () => void = () => {};
  const closed = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let renderRequests = 0;
  const tui = {
    terminal: { columns: cols, rows },
    requestRender: () => {
      renderRequests += 1;
    },
    stop: () => {},
    start: () => {},
  };
  const ctx = {
    mode: "tui",
    hasUI: true,
    sessionManager: { getCwd: () => base },
    ui: {
      notify: (message: string) => notes.push(message),
      custom: async (
        factory: (
          tui: unknown,
          theme: unknown,
          keys: unknown,
          done: () => void,
        ) => unknown,
      ) => {
        component = (await factory(tui, theme, {}, finish)) as typeof component;
        await closed;
      },
    },
  };

  const handler = registered.get("lazygit");
  expect(handler !== undefined, "the floating window is reachable from /lazygit");
  const running = handler ? handler("", ctx) : Promise.resolve();

  const render = () => component?.render(geometry.cols) ?? [];
  let lines: string[] = [];
  for (let attempt = 0; attempt < 80; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    lines = render();
    if (lines.length === geometry.rows && lines.some((line) => /Status|Files/.test(line))) {
      break;
    }
  }

  expect(notes.length === 0, `the window opens without a warning (${notes.join("; ")})`);
  expect(lines.length === geometry.rows, `the overlay is ${geometry.rows} rows tall`);
  expect(
    lines.every((line) => visibleWidth(line) === geometry.cols),
    `every overlay row is ${geometry.cols} columns wide`,
  );
  expect((lines[0] ?? "").includes("lazygit"), "the frame carries the app title");

  // The pane is parsed once per capture, not once per render: pi calls
  // `render()` on every frame it draws.
  let warm = 0;
  for (let i = 0; i < 200; i += 1) {
    const start = process.hrtime.bigint();
    component?.render(geometry.cols);
    warm += Number(process.hrtime.bigint() - start) / 1e6;
  }
  expect(warm / 200 < 0.5, `a cached render is cheap (${(warm / 200).toFixed(3)} ms)`);

  // An unchanged pane asks for no render: while idle only the app's own
  // animation (lazygit's fetching spinner) changes the frame.
  renderRequests = 0;
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(
    renderRequests <= 10,
    `an idle window renders rarely (${renderRequests}/s at a ${process.env.PI_FLOAT_POLL_MS}ms poll)`,
  );
  expect(lines.some((line) => /Status|Files/.test(line)), "the frame carries real lazygit output");
  expect(rawKeysActive(), "ctrl+k reaches the app while the window is open");

  // Type into the window: the arrow key must go through `send-keys -H`.
  component?.handleInput("\x1b[B");
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(render().length === geometry.rows, "a keystroke does not break the frame");

  // The app quitting is an "exited" frame, not a crash.
  const sessionNameLive = sessionNames()[0];
  expect(sessionNameLive !== undefined, "the window owns a tmux session");

  // A terminal resize reflow both the overlay and the pane under it.
  if (sessionNameLive) {
    const shrunk = floatGeometry(100, 30);
    tui.terminal.columns = 100;
    tui.terminal.rows = 30;
    const resized = component?.render(shrunk.cols) ?? [];
    expect(
      resized.length === shrunk.rows &&
        resized.every((line) => visibleWidth(line) === shrunk.cols),
      "a resize redraws the overlay at the new size",
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    const paneWidth = tmuxRun(
      "display",
      "-p",
      "-t",
      sessionNameLive,
      "#{pane_width}x#{pane_height}",
    ).trim();
    expect(
      paneWidth === `${shrunk.paneCols}x${shrunk.paneRows}`,
      `the pane follows the overlay (${paneWidth} vs ${shrunk.paneCols}x${shrunk.paneRows})`,
    );
  }

  if (sessionNameLive) {
    tmuxRun(...killSessionArgs(sessionNameLive));
    let exited = render();
    for (let attempt = 0; attempt < 20 && !exited.at(-1)?.includes("exited"); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      exited = render();
    }
    expect((exited.at(-1) ?? "").includes("exited"), "a dead app leaves an exited frame");
    component?.handleInput("\x1b");
  }

  await running;
  await closed;
  expect(sessionNames().length === 0, "closing the window kills its tmux session");
  expect(!rawKeysActive(), "the chat gets ctrl+k back after the window closes");

  // The same harness with nvim: the file renders and the cursor cell is back.
  const nvim = which("nvim", process.env.PATH ?? "");
  if (nvim) {
    writeFileSync(join(base, "hello.txt"), "cursor test\n");
    let nvimComponent:
      | { render(width: number): string[]; handleInput(data: string): void }
      | undefined;
    let nvimFinish: () => void = () => {};
    const nvimClosed = new Promise<void>((resolve) => {
      nvimFinish = resolve;
    });
    const nvimCtx = {
      mode: "tui",
      hasUI: true,
      sessionManager: { getCwd: () => base },
      ui: {
        notify: (message: string) => notes.push(message),
        custom: async (
          factory: (
            tui: unknown,
            theme: unknown,
            keys: unknown,
            done: () => void,
          ) => unknown,
        ) => {
          nvimComponent = (await factory(tui, theme, {}, nvimFinish)) as typeof nvimComponent;
          await nvimClosed;
        },
      },
    };
    const nvimHandler = registered.get("nvim");
    expect(nvimHandler !== undefined, "/nvim is registered");
    const nvimRunning = nvimHandler ? nvimHandler("hello.txt", nvimCtx) : Promise.resolve();
    let nvimLines: string[] = [];
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      nvimLines = nvimComponent?.render(geometry.cols) ?? [];
      if (nvimLines.some((line) => line.includes("hello.txt"))) break;
    }
    expect((nvimLines[0] ?? "").includes("nvim"), "the nvim frame carries the app title");
    expect(nvimLines.some((line) => line.includes("hello.txt")), "nvim renders the requested file");
    expect(
      nvimLines.some((line) => line.includes("\x1b[7m")),
      "the pane cursor is painted back into the frame",
    );
    // `:q!` leaves nvim, then ctrl+q closes the exited window.
    for (const key of [":", "q", "!", "\r"]) nvimComponent?.handleInput(key);
    await new Promise((resolve) => setTimeout(resolve, 400));
    nvimComponent?.handleInput("\x11");
    await nvimRunning;
    await nvimClosed;
    expect(sessionNames().length === 0, "the nvim window is cleaned up too");
  } else {
    console.log("skip nvim e2e: nvim not installed");
  }

  try {
    execFileSync(tmux, [...tmuxPrefix(socket), "kill-server"], { stdio: "ignore" });
  } catch {
    // already gone
  }
}

if (e2e) await runE2E();

rmSync(base, { recursive: true, force: true });

if (failures > 0) {
  console.error(`\n${failures}/${checks} float invariants failed`);
  process.exit(1);
}
console.log(
  `float: ${checks} invariants hold (${[live && "live tmux", e2e && "overlay e2e"].filter(Boolean).join(" + ") || "pure logic"}, no tool registered)`,
);
