#!/usr/bin/env node
/**
 * Invariants for clean copy (`extensions/pi-copy` + `_shared/copy.ts` +
 * `_shared/selection.ts`).
 *
 *   node scripts/copy-check.mts
 *
 * Covers the two sides of the feature without a TTY:
 *   - selected text stays in the chat scroll view even while the non-capturing
 *     project pill is visible, and the overlay itself is masked from the
 *     reverse-video selection highlight;
 *   - inline code, fenced blocks and messages carry copy buttons whose APC
 *     markers resolve back to clean source, and copied selections never keep
 *     the injected buttons/markers.
 */
import { Markdown, TuiAltScreen, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import {
  COPY_GLYPH,
  collectCopyElements,
  copyEntry,
  copyToken,
  extractCodeFromLines,
  installInlineCopyButtons,
  parseCopyBits,
  parseCopyButtons,
  stripCopyMarkers,
  stripCopyTokens,
} from "../src/agent/extensions/_shared/copy.ts";
import { installHairlineFences } from "../src/agent/extensions/_shared/markdown.ts";
import { installSelectionIsolation } from "../src/agent/extensions/_shared/selection.ts";

let failures = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  if (!ok) failures += 1;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
};

const theme = {
  heading: (text: string) => text,
  link: (text: string) => text,
  linkUrl: (text: string) => text,
  code: (text: string) => `\x1b[36m${text}\x1b[39m`,
  codeBlock: (text: string) => `\x1b[32m${text}\x1b[39m`,
  codeBlockBorder: (text: string) => `\x1b[90m${text}\x1b[39m`,
  quote: (text: string) => text,
  quoteBorder: (text: string) => text,
  hr: (text: string) => text,
  listBullet: (text: string) => text,
  bold: (text: string) => text,
  italic: (text: string) => text,
  strikethrough: (text: string) => text,
  underline: (text: string) => text,
  codeBlockIndent: "  ",
};

installHairlineFences();
installInlineCopyButtons();
installSelectionIsolation();

/* ---------------------------------------------------------- element parsing */

const parsed = parseCopyBits(
  ["Prose with `foo` and `foo` again and `bar`.", "", "```ts", "const a = `x`;", "```", "", "```", "plain", "```"].join("\n"),
);
check("code blocks parsed", parsed.code.length === 2 && parsed.code[0]?.lang === "ts", JSON.stringify(parsed.code));
check("inline code deduplicated", parsed.inline.join(",") === "foo,bar", JSON.stringify(parsed.inline));

const branch = [
  { type: "message", message: { role: "user", content: [{ type: "text", text: "copy `alpha` please\n\n```rb\nputs 1\n```" }] } },
  { type: "message", message: { role: "assistant", content: [{ type: "text", text: "done `beta`" }] } },
];
const elements = collectCopyElements(branch);
check(
  "elements newest group first",
  elements[0]?.kind === "message" &&
    elements[0]?.text === "done `beta`" &&
    elements[1]?.kind === "inline" &&
    elements[1]?.text === "beta",
  JSON.stringify(elements.map((item) => `${item.kind}:${item.text}`)),
);
check(
  "older group keeps message, code, inline",
  elements.slice(2).map((item) => item.kind).join(",") === "message,code,inline",
  JSON.stringify(elements.slice(2).map((item) => item.kind)),
);

/* --------------------------------------------------------- rendered buttons */

const doc = new Markdown(
  "Inline `alpha` and `beta`.\n\n```ts\nconst x = 1;\n```\n",
  1,
  0,
  theme,
  undefined,
  { transform: (text) => text },
);
const rendered = doc.render(48);
const plainLines = rendered.map((line) => stripTerminalSequences(stripCopyMarkers(line)));
const inlineLine = plainLines.find((line) => line.includes("alpha")) ?? "";
check("inline code has copy glyph", inlineLine.includes(`${COPY_GLYPH}`), JSON.stringify(inlineLine));
check("inline buttons fit width", rendered.every((line) => visibleWidth(line) <= 48));
const inlineButtons = rendered.flatMap((line) => parseCopyButtons(line)).filter((b) => b.entry?.kind === "inline");
check(
  "inline button resolves clean source",
  inlineButtons.length === 2 && inlineButtons[0]?.entry?.text === "alpha" && inlineButtons[1]?.entry?.text === "beta",
  JSON.stringify(inlineButtons.map((b) => b.entry?.text)),
);
const frame = rendered.find((line) => parseCopyButtons(line).some((b) => b.entry?.kind === "code"));
const frameButtons = frame ? parseCopyButtons(frame) : [];
const frameIndex = rendered.indexOf(frame ?? "");
check(
  "fence carries code button",
  frameButtons[0]?.entry?.kind === "code" && extractCodeFromLines(rendered, frameIndex) === "const x = 1;",
  JSON.stringify({ entry: frameButtons[0]?.entry, code: extractCodeFromLines(rendered, frameIndex) }),
);
check("fence still hairline", !plainLines.some((line) => line.trimStart().startsWith("```")), JSON.stringify(plainLines));

const tagText = "**tag** " + copyToken("message body `x`", "message");
const tagDoc = new Markdown(tagText, 0, 0, theme, undefined, { transform: (text) => text });
const tagButtons = tagDoc.render(40).flatMap((line) => parseCopyButtons(line));
check(
  "message tag button resolves message source",
  tagButtons.length === 1 && tagButtons[0]?.entry?.kind === "message" && tagButtons[0].entry.text === "message body `x`",
  JSON.stringify(tagButtons.map((b) => b.entry?.text)),
);
check("copy token id is stable", copyEntry(copyToken("same", "inline").replace(/^.*cp:|\x07.*$/g, ""))?.text === "same");

const marked = `pre ${copyToken("foo", "inline")} post`;
check(
  "selection text strips injected button",
  stripCopyTokens(marked) === "pre post",
  JSON.stringify(stripCopyTokens(marked)),
);
check("terminal output strips marker only", stripCopyMarkers(marked) === `pre ${COPY_GLYPH} post`);
check("raw marker is zero-width", visibleWidth(copyToken("zzzz", "inline")) === visibleWidth(COPY_GLYPH));

/* ----------------------------------------------------- selection isolation */

const proto = TuiAltScreen.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
const overlay = {
  component: {},
  options: { nonCapturing: true },
  hidden: false,
  bounds: { row: 0, col: 2, width: 3, height: 1 },
};
const fakeHas = Object.create(TuiAltScreen.prototype) as {
  overlayStack: unknown[];
  isOverlayVisible: () => boolean;
  hasOverlay: () => boolean;
};
fakeHas.overlayStack = [overlay];
fakeHas.isOverlayVisible = () => true;
check("non-capturing overlay does not block chat selection", fakeHas.hasOverlay() === false);
fakeHas.overlayStack = [{ ...overlay, options: {} }];
check("capturing overlay still blocks", fakeHas.hasOverlay() === true);

const lines = ["abcdef", "second line"];
const scrollView = {
  scrollTop: 0,
  viewportHeight: 10,
  scrollBy: () => 0,
  scrollTo: () => undefined,
  isScrollbarActive: () => false,
};
const rootBox = {
  rect: { x: 0, y: 0, width: 30, height: 10 },
  clip: { x: 0, y: 0, width: 30, height: 10 },
  children: [],
  layer: 0,
  scrollView,
  scrollContentLines: lines,
};
const frameLayout = { root: rootBox, primaryScrollView: scrollView };

interface SelectionFake {
  terminal: { columns: number; rows: number };
  currentLayout: unknown;
  overlayStack: unknown[];
  previousScreen: string[];
  selectionAnchor?: { row: number; col: number; scrollView?: unknown };
  selectionFocus?: { row: number; col: number; scrollView?: unknown };
  selectionGranularity?: string;
  selectionPressActive?: boolean;
  selectionDragged?: boolean;
  lastClick?: unknown;
  requestRender: () => void;
  isOverlayVisible: () => boolean;
}

const makeFake = (): SelectionFake => {
  const fake = Object.create(TuiAltScreen.prototype) as SelectionFake;
  fake.terminal = { columns: 30, rows: 10 };
  fake.currentLayout = frameLayout;
  fake.overlayStack = [overlay];
  fake.previousScreen = lines;
  fake.requestRender = () => {};
  fake.isOverlayVisible = () => true;
  return fake;
};

const selectionFake = makeFake();
(proto.handleSelectionMouseEvent as (this: SelectionFake, event: unknown) => void).call(selectionFake, {
  button: 0,
  release: false,
  x: 1,
  y: 1,
});
check(
  "press inside chat anchors a scrolled selection",
  selectionFake.selectionAnchor?.scrollView === scrollView && selectionFake.selectionPressActive === true,
  JSON.stringify(selectionFake.selectionAnchor),
);

const outsideFake = makeFake();
(proto.handleSelectionMouseEvent as (this: SelectionFake, event: unknown) => void).call(outsideFake, {
  button: 0,
  release: false,
  x: 25,
  y: 12,
});
check("press outside chat starts no selection", outsideFake.selectionPressActive !== true);

const paintFake = makeFake();
paintFake.selectionAnchor = { row: 0, col: 0, scrollView };
paintFake.selectionFocus = { row: 0, col: 6, scrollView };
const painted = (proto.applySelection as (this: SelectionFake, screen: string[], layout: unknown) => string[]).call(
  paintFake,
  ["abcdef"],
  frameLayout,
);
check(
  "overlay cells stay outside selection highlight",
  painted[0] === "\x1b[7mab\x1b[27mcde\x1b[7mf\x1b[27m",
  JSON.stringify(painted[0]),
);

const copyFake = makeFake();
copyFake.selectionAnchor = { row: 0, col: 0, scrollView };
copyFake.selectionFocus = { row: 0, col: 8, scrollView };
lines[0] = `ab ${copyToken("alpha", "inline")} cd`;
const selected = (proto.getActiveSelectionText as (this: SelectionFake) => string | undefined).call(copyFake);
check("selected text strips the copy button", selected === "ab cd", JSON.stringify(selected));
if (selected === "ab cd") lines[0] = "abcdef";

console.log(failures === 0 ? "\nok — no invariant violations" : `\n${failures} invariant violation(s)`);
process.exit(failures === 0 ? 0 : 1);
