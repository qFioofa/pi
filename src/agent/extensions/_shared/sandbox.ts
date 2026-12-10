/**
 * pi-sandbox — the write boundary for every non-build mode.
 *
 * The old trim profile expressed "plan mode" by removing `edit`/`write`
 * outright, which also removed `bash`. That is too blunt: planning needs to
 * run tests, `rg`, `git status` and the diagram renderer, and the agent still
 * wants to sketch a fix somewhere. So writes are not denied, they are
 * *relocated*: build (`off`) writes wherever it wants, plan / read / strict may
 * only write inside `/tmp/pi`. Copy a file there, edit the copy, and the
 * repository stays clean.
 *
 * The shell half is a guardrail, not a jail. It reads the command line, so a
 * compiled helper, an MCP server or an inline interpreter could still reach
 * outside; inline interpreters are refused for exactly that reason. The rest —
 * redirections, `rm`/`mv`/`cp`/`tee`/`mkdir`, in-place `sed`, `git` writers,
 * `find -delete`, `dd`, `tar -x` — is what a model actually types.
 *
 *   PI_SANDBOX=/tmp/pi node scripts/sandbox-check.mts   # invariants
 */
import { mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { TrimProfile } from "./features.ts";

export const SANDBOX_ROOT = process.env.PI_SANDBOX?.trim() || "/tmp/pi";

/** build (`off`) is free; every other mode is confined to the sandbox. */
export function isSandboxed(profile: TrimProfile): boolean {
  return profile !== "off";
}

export function ensureSandbox(root: string = SANDBOX_ROOT): string {
  try {
    mkdirSync(root, { recursive: true });
  } catch {
    // A blocked write reports the real problem; startup must not throw.
  }
  return root;
}

function expandTilde(raw: string): string {
  return raw.replace(/^~(?=$|[\\/])/, homedir());
}

/**
 * `realpathSync` on the closest existing ancestor plus the missing tail, so a
 * symlink inside the sandbox cannot point a write back into the project.
 */
function realpathBest(path: string): string {
  let current = path;
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(current);
      return tail.length === 0 ? real : join(real, ...tail.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return path;
      tail.push(basename(current));
      current = parent;
    }
  }
}

export function canonicalPath(raw: string, cwd: string): string {
  const expanded = expandTilde(raw.trim());
  return realpathBest(isAbsolute(expanded) ? expanded : resolve(cwd, expanded));
}

function insideCanonical(target: string, base: string): boolean {
  return target === base || target.startsWith(`${base}${sep}`);
}

export function insideSandbox(raw: string, cwd: string, root: string = SANDBOX_ROOT): boolean {
  return insideCanonical(canonicalPath(raw, cwd), canonicalPath(root, cwd));
}

export interface SandboxViolation {
  /** Command segment that would write outside the sandbox. */
  segment: string;
  /** Offending path, `inline code` or the working directory. */
  target: string;
}

interface Token {
  text: string;
  /** The token carried quotes, so a `>` inside it is not a redirection. */
  quoted: boolean;
  /** The token carried a backslash escape: `\>` is a comparison, not a write. */
  escaped: boolean;
}

function tokenize(segment: string): Token[] {
  const tokens: Token[] = [];
  let text = "";
  let quoted = false;
  let escaped = false;
  let quote: string | null = null;

  const flush = (): void => {
    if (text.length > 0) tokens.push({ text, quoted, escaped });
    text = "";
    quoted = false;
    escaped = false;
  };

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < segment.length) {
        text += segment[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      text += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      quoted = true;
      continue;
    }
    if (ch === "\\" && i + 1 < segment.length) {
      text += segment[i + 1];
      escaped = true;
      i += 1;
      continue;
    }
    if (ch === " " || ch === "\t") {
      flush();
      continue;
    }
    text += ch;
  }
  flush();
  return tokens;
}

/** `;`, `&&`, `||`, `|` and newlines, but never inside quotes. */
function splitSegments(command: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: string | null = null;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    const next = command[i + 1];
    if (quote) {
      current += ch;
      if (ch === "\\" && quote === '"' && next != null) {
        current += next;
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "\\" && next != null) {
      current += ch + next;
      i += 1;
      continue;
    }
    if (ch === "\n" || ch === ";") {
      parts.push(current);
      current = "";
      continue;
    }
    if ((ch === "&" || ch === "|") && next === ch) {
      parts.push(current);
      current = "";
      i += 1;
      continue;
    }
    if (ch === "|") {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const PREFIX_WORDS = new Set([
  "sudo",
  "doas",
  "command",
  "builtin",
  "exec",
  "env",
  "nohup",
  "time",
  "nice",
  "ionice",
  "stdbuf",
  "xargs",
  "busybox",
  "bundle",
  "npx",
  "pnpm",
  "yarn",
  "bunx",
  "poetry",
  "pipenv",
  "uv",
  "cargo",
  "npm",
  "mix",
  "make",
  "rails",
  "rake",
  "go",
]);
/** Flags of the wrappers above that swallow the next word. */
const PREFIX_VALUE_FLAGS = new Set([
  "-u",
  "-g",
  "-p",
  "-C",
  "-T",
  "-n",
  "-I",
  "-L",
  "-P",
  "-s",
  "--user",
  "--group",
  "--chdir",
  "--unset",
  "--set",
  "--max-args",
  "--delimiter",
  "--max-procs",
]);

/** `sudo -u root rm -rf x` hides the command word behind wrappers and flags. */
interface CommandHead {
  /** Index of the command word in the token list. */
  index: number;
  /** Wrapper words before the command: `bundle`, `exec`, `sudo`… */
  chain: string[];
}

function commandHead(tokens: Token[]): CommandHead {
  const chain: string[] = [];
  let index = 0;
  while (index < tokens.length) {
    const word = tokens[index]!.text;
    if (ASSIGNMENT.test(word)) {
      index += 1;
      continue;
    }
    if (!PREFIX_WORDS.has(word)) break;
    chain.push(word);
    index += 1;
    while (index < tokens.length && tokens[index]!.text.startsWith("-")) {
      const flag = tokens[index]!.text;
      index += 1;
      if (PREFIX_VALUE_FLAGS.has(flag) && index < tokens.length && !tokens[index]!.text.startsWith("-")) {
        index += 1;
      }
    }
  }
  return { index, chain };
}

const SKIP_TARGETS = new Set([
  "/dev/null",
  "/dev/stdout",
  "/dev/stderr",
  "/dev/tty",
  "/dev/zero",
  "/dev/random",
  "/dev/urandom",
]);
/** fd plumbing, stdin/stdout, `/dev/fd/N`: nothing lands on disk. */
const SKIP_TARGET_PATTERN = /^(?:&?\d+|\/dev\/fd\/\d+|\/proc\/(?:self|\d+)\/fd\/\d+|-)$/;

function redirectTargets(tokens: Token[]): string[] {
  const targets: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.quoted || token.escaped) continue;
    const at = token.text.search(/>>?/);
    if (at < 0) continue;
    const rest = token.text.slice(at).replace(/^>>?/, "");
    if (rest.length > 0) {
      targets.push(rest);
      continue;
    }
    const next = tokens[i + 1];
    if (next) targets.push(next.text);
  }
  return targets;
}

const WRITERS_ALL = new Set([
  "rm",
  "rmdir",
  "unlink",
  "shred",
  "mv",
  "tee",
  "touch",
  "mkdir",
  "truncate",
  "chmod",
  "chown",
  "chgrp",
  "patch",
]);
const WRITERS_DEST = new Set(["cp", "ln", "rsync", "install", "scp", "zip", "7z", "7za"]);
const INPLACE = new Set(["sed", "perl", "ruby", "awk"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "ash"]);
const INLINE_CODE = new Set([
  "python",
  "python2",
  "python3",
  "node",
  "nodejs",
  "deno",
  "bun",
  "ruby",
  "perl",
  "php",
  "lua",
  "Rscript",
  "groovy",
  "osascript",
]);
const INLINE_FLAGS = new Set(["-c", "-e", "--eval", "-p", "--print", "-r", "-E"]);

/** Formatters only write when asked; `prettier` alone just prints. */
const FORMATTERS = new Set([
  "rubocop",
  "standardrb",
  "standard",
  "eslint",
  "prettier",
  "stylelint",
  "biome",
  "gofmt",
  "gofumpt",
  "rustfmt",
  "black",
  "isort",
  "phpcbf",
  "clang-format",
]);
const FORMAT_FLAGS = new Set([
  "-a",
  "-A",
  "-w",
  "-i",
  "--fix",
  "--write",
  "--write-in-place",
  "--in-place",
  "--auto-correct",
  "--autocorrect",
  "--autocorrect-all",
]);

const GIT_WRITERS = new Set([
  "checkout",
  "restore",
  "reset",
  "clean",
  "apply",
  "am",
  "stash",
  "commit",
  "merge",
  "rebase",
  "cherry-pick",
  "revert",
  "pull",
  "add",
  "rm",
  "mv",
  "init",
  "switch",
  "submodule",
  "worktree",
  "filter-branch",
  "config",
  "gc",
  "prune",
  "repack",
  "update-index",
  "sparse-checkout",
  "bisect",
  "commit-tree",
  "checkout-index",
]);
const GIT_BRANCH_WRITERS = new Set(["-d", "-D", "-m", "-M", "-f", "--delete", "--move", "--force"]);
const GIT_CONFIG_READERS = new Set([
  "--get",
  "--get-all",
  "--get-regexp",
  "--get-urlmatch",
  "--list",
  "-l",
  "--show-origin",
]);
const GIT_VALUE_FLAGS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
  "--config-env",
]);

/** `npm install`, `bundle install`, `pip install` write the project tree. */
const PACKAGE_MANAGERS = new Set([
  "npm",
  "yarn",
  "pnpm",
  "bun",
  "bundle",
  "gem",
  "pip",
  "pip3",
  "uv",
  "poetry",
  "cargo",
  "mix",
  "composer",
  "brew",
  "make",
  "apt",
  "apt-get",
  "dnf",
  "pacman",
]);
const INSTALL_WORDS = new Set([
  "install",
  "add",
  "ci",
  "update",
  "upgrade",
  "remove",
  "uninstall",
  "get",
  "deps",
  "lock",
  "vendor",
]);

function pathArgs(args: string[]): string[] {
  return args.filter((arg) => !arg.startsWith("-") && !/^\d+$/.test(arg));
}

function valueOf(args: string[], ...flags: string[]): string | undefined {
  for (const flag of flags) {
    const index = args.indexOf(flag);
    if (index >= 0 && index + 1 < args.length) return args[index + 1];
  }
  return undefined;
}

function stripFlagValues(args: string[], valued: Set<string>): string[] {
  const kept: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (valued.has(args[i]!)) {
      i += 1;
      continue;
    }
    kept.push(args[i]!);
  }
  return kept;
}

/** `sed -i 's/a/b/' file` — the script is not a path. */
function scriptAwarePaths(args: string[]): string[] {
  const paths: string[] = [];
  let skipScript = true;
  let hasExpression = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "-e" || arg === "--expression" || arg === "-f" || arg === "--file") {
      hasExpression = true;
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) continue;
    if (skipScript && !hasExpression) {
      skipScript = false;
      continue;
    }
    paths.push(arg);
  }
  return paths;
}

export function bashWritesOutsideSandbox(
  command: string,
  cwd: string,
  root: string = SANDBOX_ROOT,
): SandboxViolation[] {
  return analyze(command, canonicalPath(cwd, cwd), canonicalPath(root, cwd), 0);
}

function analyze(command: string, cwd: string, base: string, depth: number): SandboxViolation[] {
  const violations: SandboxViolation[] = [];
  if (depth > 4) return violations;

  /** `cd /tmp/pi && rm -rf x` must resolve `x` inside the sandbox. */
  let at = cwd;

  for (const raw of splitSegments(command)) {
    const segment = raw.trim();
    if (!segment) continue;
    const tokens = tokenize(segment);
    if (tokens.length === 0) continue;

    const head = commandHead(tokens);
    const index = head.index;
    const name = index < tokens.length ? basename(tokens[index]!.text) : "";
    const args = tokens.slice(index + 1).map((token) => token.text);

    const see = (target: string): void => {
      if (target.length === 0) return;
      if (!violations.some((item) => item.target === target && item.segment === segment)) {
        violations.push({ segment, target });
      }
    };
    const check = (target: string): void => {
      if (SKIP_TARGETS.has(target) || SKIP_TARGET_PATTERN.test(target)) return;
      if (!insideCanonical(canonicalPath(target, at), base)) see(target);
    };

    for (const target of redirectTargets(tokens)) check(target);

    if (name === "cd") {
      const target = args.find((arg) => !arg.startsWith("-"));
      if (target) at = canonicalPath(target, at);
      continue;
    }
    if (!name) continue;

    if (SHELLS.has(name)) {
      const flag = args.findIndex((arg) => arg === "-c" || arg === "--command");
      const inner = flag >= 0 ? args[flag + 1] : undefined;
      if (inner) violations.push(...analyze(inner, at, base, depth + 1));
      continue;
    }

    const inPlace = args.some(
      (arg) => arg === "--in-place" || /^-i/.test(arg) || arg.startsWith("--in-place="),
    );

    if (INLINE_CODE.has(name) && !inPlace && args.some((arg) => INLINE_FLAGS.has(arg))) {
      // `python3 -c 'open("/repo/x","w")'` is invisible to a command-line check.
      see("inline code");
      continue;
    }
    if (INPLACE.has(name) && inPlace) {
      for (const path of scriptAwarePaths(args)) check(path);
      continue;
    }
    const installs =
      (head.chain.some((word) => PACKAGE_MANAGERS.has(word)) && INSTALL_WORDS.has(name)) ||
      (PACKAGE_MANAGERS.has(name) &&
        INSTALL_WORDS.has(args.find((arg) => !arg.startsWith("-")) ?? ""));
    if (installs) {
      check(at);
      continue;
    }
    if (FORMATTERS.has(name)) {
      const rewrites =
        args.some((arg) => FORMAT_FLAGS.has(arg)) ||
        (name === "black" && !args.some((arg) => arg.startsWith("--check") || arg.startsWith("--diff")));
      if (!rewrites) continue;
      const paths = pathArgs(args);
      if (paths.length === 0) check(at);
      for (const path of paths) check(path);
      continue;
    }
    if (WRITERS_DEST.has(name)) {
      const dest = [...args].reverse().find((arg) => !arg.startsWith("-"));
      if (dest) check(dest);
      continue;
    }
    if (WRITERS_ALL.has(name)) {
      for (const path of pathArgs(args)) check(path);
      continue;
    }
    if (name === "dd") {
      for (const arg of args) {
        if (arg.startsWith("of=")) check(arg.slice(3));
      }
      continue;
    }
    if (name === "find") {
      const action = args.findIndex(
        (arg) => arg === "-delete" || arg === "-exec" || arg === "-execdir" || arg === "-ok",
      );
      if (action < 0) continue;
      for (const path of pathArgs(args.slice(0, action))) check(path);
      continue;
    }
    if (name === "tar") {
      const writes = args.some(
        (arg) =>
          /^--?(?:[a-zA-Z]*[xc][a-zA-Z]*)$/.test(arg) ||
          arg === "--extract" ||
          arg === "--create" ||
          arg === "--append",
      );
      if (!writes) continue;
      check(valueOf(args, "-C", "--directory") ?? at);
      continue;
    }
    if (name === "unzip") {
      check(valueOf(args, "-d", "--directory") ?? at);
      continue;
    }
    if (name === "git") {
      const gitArgs = stripFlagValues(args, GIT_VALUE_FLAGS);
      const sub = gitArgs.find((arg) => !arg.startsWith("-"));
      if (!sub) continue;
      if (sub === "clone") {
        const dest = [...gitArgs].reverse().find((arg) => !arg.startsWith("-") && arg !== sub);
        check(dest ?? at);
        continue;
      }
      if (sub === "branch" || sub === "tag") {
        if (!args.some((arg) => GIT_BRANCH_WRITERS.has(arg))) continue;
      } else if (sub === "config" && args.some((arg) => GIT_CONFIG_READERS.has(arg))) {
        // `git config --get user.name` is a read; `git config user.name x` is not.
        continue;
      } else if (!GIT_WRITERS.has(sub)) {
        continue;
      }
      check(valueOf(args, "-C", "--work-tree") ?? at);
    }
  }
  return violations;
}
