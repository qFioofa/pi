/**
 * Skill chips: pick a skill once, keep it as a removable chip above the editor,
 * then type the task. Nothing is sent until you actually submit the prompt.
 *
 * Why: `/skill:name` is a core command, and core expands + sends it the moment
 * the line is submitted — so choosing a skill from the `/` menu fires a bare
 * skill into the agent. This extension turns that bare command into state:
 *
 *   /skill:plantuml            → chip, no message sent (`handled`)
 *   chip + "нарисуй схему"     → `/skill:plantuml нарисуй схему` (one transform)
 *
 * The expansion itself stays native: the chip is prepended as a `/skill:name`
 * prefix, so Pi loads `SKILL.md`, resolves its directory and appends the rest
 * of the line as the user request — exactly as `docs/skills.md` describes.
 *
 * Entry points: `/skill` (picker), `/skill <name>`, `/skill off`, `alt+x`,
 * leader `i s`, or just submitting a bare `/skill:name`.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import { G } from "../_shared/glyphs.ts";
import { fit, oc } from "../_shared/opencode.ts";
import { selectOverlay } from "../_shared/overlay.ts";
import { registerLeader } from "../_shared/leader.ts";

const WIDGET = "pi-skill-chip";
/** A submitted line that is nothing but a skill command: no task yet. */
const BARE_SKILL = /^\/(skill:\S+)\s*$/;
const DETACH = new Set(["off", "clear", "none", "detach"]);

interface SkillInfo {
  /** command name without the leading slash, e.g. `skill:plantuml` */
  command: string;
  /** short name used in the chip and in `/skill <name>` */
  name: string;
  description: string;
}

function skillList(pi: ExtensionAPI): SkillInfo[] {
  return pi
    .getCommands()
    .filter((command) => command.source === "skill")
    .map((command) => {
      const name = command.name.replace(/^skill:/, "");
      return { command: command.name, name, description: command.description?.trim() ?? "" };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function normalize(raw: string): string {
  return raw.trim().replace(/^\/?/, "").replace(/^skill:/i, "");
}

export default function piSkill(pi: ExtensionAPI) {
  /** Attached skill command (`skill:plantuml`) or null when no chip is shown. */
  let attached: string | null = null;

  function paint(ctx: ExtensionContext): void {
    if (!ctx.hasUI || ctx.mode !== "tui") return;
    if (!attached) {
      ctx.ui.setWidget(WIDGET, undefined);
      return;
    }
    const name = attached.replace(/^skill:/, "");
    ctx.ui.setWidget(
      WIDGET,
      (_tui, theme) => ({
        render(width: number) {
          const mark = G.skill
            ? `${theme.style(G.skill, { fg: oc("accent"), bold: true })} `
            : "";
          const label = `${mark}${theme.style(`skill:${name}`, { fg: oc("accent"), bold: true })}`;
          const remove = G.cross
            ? `${theme.style(G.cross, { fg: oc("muted"), bold: true })} ${theme.style("alt+x", { fg: oc("muted") })}`
            : theme.style("alt+x", { fg: oc("muted") });
          const hint = theme.style("· enter sends it with your text", { fg: oc("dim") });
          return [fit(` ${label}  ${remove}  ${hint}`, width)];
        },
        invalidate() {},
      }),
      { placement: "aboveEditor" },
    );
  }

  function set(command: string, ctx: ExtensionContext): void {
    attached = command.startsWith("skill:") ? command : `skill:${command}`;
    paint(ctx);
    if (ctx.hasUI) {
      ctx.ui.notify(`${attached.replace(/^skill:/, "skill: ")} attached — type the task, enter sends · alt+x removes`, "info");
    }
  }

  function clear(ctx: ExtensionContext, silent = false): boolean {
    if (!attached) return false;
    const name = attached.replace(/^skill:/, "");
    attached = null;
    paint(ctx);
    if (ctx.hasUI && !silent) ctx.ui.notify(`skill: ${name} detached`, "info");
    return true;
  }

  /** Look up a chip target; no side effects, so the input hook stays quiet. */
  function find(raw: string): SkillInfo | undefined {
    const wanted = normalize(raw).toLowerCase();
    if (!wanted) return undefined;
    const skills = skillList(pi);
    return (
      skills.find((skill) => skill.name.toLowerCase() === wanted) ??
      skills.find((skill) => skill.command.toLowerCase() === `skill:${wanted}`) ??
      skills.find((skill) => skill.name.toLowerCase().startsWith(wanted))
    );
  }

  /** Resolve a chip target from a command; unknown names are reported. */
  function resolve(raw: string, ctx: ExtensionContext): SkillInfo | undefined {
    const found = find(raw);
    if (!found) {
      const names = skillList(pi).map((skill) => skill.name);
      ctx.ui.notify(
        names.length > 0
          ? `unknown skill "${raw.trim()}" — ${names.join(", ")}`
          : "no skills discovered in this session",
        "warning",
      );
    }
    return found;
  }

  async function pick(ctx: ExtensionContext): Promise<void> {
    const skills = skillList(pi);
    if (skills.length === 0) {
      ctx.ui.notify("no skills discovered in this session", "warning");
      return;
    }
    const options = skills.map((skill) =>
      skill.description ? `${skill.name} — ${skill.description}` : skill.name,
    );
    const active = attached
      ? Math.max(0, skills.findIndex((skill) => skill.command === attached))
      : 0;
    const picked = await selectOverlay(ctx, "skill → chip (nothing is sent)", options, {
      active,
      width: "70%",
      hint: `${G.up || "↑"}${G.down || "↓"} move · ${G.enter || "enter"} attach · esc cancel`,
    });
    if (!picked) return;
    const index = options.indexOf(picked);
    if (index >= 0) set(skills[index].command, ctx);
  }

  pi.registerCommand("skill", {
    description: "Attach a skill as a removable chip: /skill | /skill <name> | /skill off",
    getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
      const needle = normalize(prefix).toLowerCase();
      const items = skillList(pi)
        .filter((skill) => !needle || skill.name.toLowerCase().startsWith(needle))
        .map((skill) => ({ value: skill.name, label: skill.name, description: skill.description }));
      return items.length > 0 ? items : null;
    },
    handler: async (args, ctx) => {
      const value = args.trim();
      if (!value) {
        await pick(ctx);
        return;
      }
      if (DETACH.has(value.toLowerCase())) {
        if (!clear(ctx)) ctx.ui.notify("no skill chip attached", "info");
        return;
      }
      const skill = resolve(value, ctx);
      if (skill) set(skill.command, ctx);
    },
  });

  pi.registerShortcut("alt+x", {
    description: "Remove the skill chip above the editor",
    handler: async (ctx) => {
      if (!clear(ctx) && ctx.hasUI) ctx.ui.notify("no skill chip attached", "info");
    },
  });

  registerLeader({ keys: "i s", label: "skill → chip picker", run: (ctx) => pick(ctx) });

  pi.on("input", (event, ctx) => {
    // Extension-injected prompts (`sendUserMessage`) must never loop back here.
    if (event.source !== "interactive") return { action: "continue" };
    const text = event.text.trim();

    // A submitted bare skill — what the `/` menu produces. Swallow it: proven
    // to exist as a skill command, then hold it as a chip instead of a turn.
    const bare = BARE_SKILL.exec(text);
    if (bare) {
      const skill = find(bare[1]);
      if (skill) {
        set(skill.command, ctx);
        return { action: "handled" };
      }
      return { action: "continue" };
    }

    if (!attached) return { action: "continue" };
    // The line already carries its own skill command — leave it to core, but tell
    // pi-chat which skill is about to expand so the block can be labelled.
    if (/^\/skill:/.test(text)) {
      const name = /^\/skill:([^\s]+)/.exec(text)?.[1] ?? "";
      if (name) pi.events.emit("chat:skill", { name });
      clear(ctx, true);
      return { action: "continue" };
    }

    const command = attached;
    clear(ctx, true);
    pi.events.emit("chat:skill", { name: command.replace(/^skill:/, "") });
    return {
      action: "transform",
      text: text ? `/${command} ${text}` : `/${command}`,
      ...(event.images ? { images: event.images } : {}),
    };
  });

  pi.on("session_start", (_event, ctx) => {
    attached = null;
    paint(ctx);
  });

  pi.on("session_shutdown", () => {
    attached = null;
  });
}
