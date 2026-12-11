/**
 * pi-history — `/history` is the native `/resume` picker under another name.
 *
 * Why an extension rather than an input rewrite: core slash commands
 * (`/resume`, `/fork`, `/model`…) are matched in the editor submit handler
 * *before* the `input` event fires, so `/history` → `/resume` transform would
 * never reach that branch. Registering a command gives us the dispatch, and
 * `SessionSelectorComponent` — the very component `/resume` renders — keeps
 * the tabs (current / all directories), sort, rename and delete behaviour
 * identical instead of re-implementing a picker.
 *
 * `ctx.switchSession(path)` is the same runtime action core calls after its
 * own selector closes, so a resume here is not a second, weaker path.
 */
import {
  SessionManager,
  SessionSelectorComponent,
  type ExtensionAPI,
  type ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";

/** Pick a session with the native selector; `undefined` on cancel. */
async function pickSession(ctx: ExtensionCommandContext): Promise<string | undefined> {
  const manager = ctx.sessionManager as unknown as {
    getCustomSessionDir?: () => string | undefined;
  };
  const sessionDir = manager.getCustomSessionDir?.();
  const cwd = ctx.sessionManager.getCwd();
  const current = ctx.sessionManager.getSessionFile();

  return ctx.ui.custom<string | undefined>(
    (tui, _theme, keybindings, done) =>
      new SessionSelectorComponent(
        (onProgress, signal) => SessionManager.list(cwd, sessionDir, onProgress, signal),
        (onProgress, signal) => SessionManager.listAll(sessionDir, onProgress, signal),
        (sessionPath) => done(sessionPath),
        () => done(undefined),
        // Core's `/resume` exits Pi here. From a command that would be a
        // surprise, so leaving the selector is just a cancel.
        () => done(undefined),
        () => tui.requestRender(),
        {
          showRenameHint: true,
          // Same rename path the native selector uses: append a session-info
          // entry, which is what `/name` writes too.
          renameSession: async (sessionFilePath, nextName) => {
            const name = (nextName ?? "").trim();
            if (!name) return;
            SessionManager.open(sessionFilePath).appendSessionInfo(name);
          },
          keybindings,
        },
        current,
      ),
    {
      overlay: true,
      overlayOptions: { anchor: "center", width: "85%", maxHeight: "85%" },
      // OSC 7501: the terminal tab says "blocked" while the picker waits.
      blocked: { kind: "question", message: "resume session" },
    },
  );
}

export default function piHistory(pi: ExtensionAPI) {
  pi.registerCommand("history", {
    description: "Alias for /resume: pick a session from history and resume it",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("history: the session picker needs the interactive UI (use `pi --resume`)", "warning");
        return;
      }
      const sessionPath = await pickSession(ctx);
      if (!sessionPath) return;
      try {
        const result = await ctx.switchSession(sessionPath);
        if (result.cancelled) ctx.ui.notify("history: resume cancelled", "info");
      } catch (error) {
        ctx.ui.notify(
          `history: ${error instanceof Error ? error.message : String(error)}`,
          "error",
        );
      }
    },
  });
}
