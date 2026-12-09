import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Remembers the model selected with `/model` (or Ctrl+P) across sessions.
 *
 * `settings.json` is a read-only Home Manager symlink, so Pi cannot persist
 * `defaultModel` there. The choice lives in `~/.pi/agent/pi-model.json`
 * instead (runtime state, like `pi-board.json`) and is applied on startup and
 * after `/new`. Resumed, forked and reloaded sessions keep their own model.
 */
interface SavedModel {
  provider: string;
  id: string;
}

function statePath(): string {
  return join(getAgentDir(), "pi-model.json");
}

function load(): SavedModel | undefined {
  const path = statePath();
  if (!existsSync(path)) return undefined;

  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<SavedModel>;
    if (typeof raw.provider === "string" && typeof raw.id === "string") {
      return { provider: raw.provider, id: raw.id };
    }
  } catch {
    // ignore malformed state; fall back to the configured default
  }
  return undefined;
}

function save(model: SavedModel): void {
  const path = statePath();
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp`;
  writeFileSync(temp, `${JSON.stringify(model, null, 2)}\n`, "utf8");
  renameSync(temp, path);
}

/** An explicit `--model` on the command line wins over the remembered one. */
function hasCliModel(): boolean {
  return process.argv
    .slice(2)
    .some((arg) => arg === "--model" || arg.startsWith("--model="));
}

export default function piModel(pi: ExtensionAPI) {
  let restoring = false;

  pi.on("model_select", async (event) => {
    if (restoring) return;
    const { provider, id } = event.model;
    if (!provider || !id) return;
    save({ provider, id });
  });

  pi.on("session_start", async (event, ctx) => {
    if (event.reason === "resume" || event.reason === "fork" || event.reason === "reload") return;
    if (hasCliModel()) return;

    const saved = load();
    if (!saved) return;
    if (ctx.model?.provider === saved.provider && ctx.model.id === saved.id) return;

    const model = ctx.modelRegistry.find(saved.provider, saved.id);
    if (!model) {
      ctx.ui.notify(
        `model: ${saved.provider}/${saved.id} is unavailable, keeping ${ctx.model?.id ?? "default"}`,
        "info",
      );
      return;
    }

    restoring = true;
    try {
      const ok = await pi.setModel(model);
      if (!ok) {
        ctx.ui.notify(`model: no credentials for ${saved.provider}/${saved.id}`, "error");
        return;
      }
      if (ctx.hasUI) ctx.ui.notify(`model: restored ${saved.provider}/${saved.id}`, "info");
    } finally {
      restoring = false;
    }
  });

  pi.registerCommand("model-forget", {
    description: "Forget the remembered model (next session uses the default)",
    handler: async (_args, ctx) => {
      const saved = load();
      rmSync(statePath(), { force: true });
      ctx.ui.notify(
        saved
          ? `model: forgot ${saved.provider}/${saved.id}`
          : "model: nothing remembered",
        "info",
      );
    },
  });
}
