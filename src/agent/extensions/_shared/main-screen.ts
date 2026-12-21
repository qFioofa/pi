/**
 * Keep the main chat screen free of warnings.
 *
 * Pi draws warnings into the transcript itself: core startup diagnostics,
 * extension `notify(..., "warning")`, version/package notices, cache-miss and
 * project-trust banners. Errors remain visible; warnings do not reach the main
 * screen at all. The handlers live on `InteractiveMode`, which the package
 * exports, and the extension loader aliases the package to the same module the
 * running TUI uses, so patching the prototype reaches the live instance.
 *
 * One status line is silenced too: `Auto-compaction cancelled`, which core
 * prints every time pi-compact blocks a threshold compaction while the
 * `auto-compact 300k` toggle is off.
 */
import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import { featureEnabled, loadState } from "./features.ts";

interface QuietProto {
  showWarning?: (message: string) => void;
  showStatus?: (message: string) => void;
  renderProjectTrustWarningIfNeeded?: () => void;
  showNewVersionNotification?: (release: unknown) => void;
  showPackageUpdateNotification?: (packages: string[]) => void;
  addCompactionCostNotice?: (notice: unknown) => void;
  maybeShowThinkingDropNotice?: (message: unknown) => void;
  maybeShowCacheMissNotice?: (message: unknown) => void;
  addCacheMissNotice?: (miss: unknown) => void;
  showLoadedResources?: (options?: {
    force?: boolean;
    showDiagnosticsWhenQuiet?: boolean;
  }) => void;
  shouldShowStartupDetails?: () => boolean;
}

let installed = false;

export function installQuietMainScreen(): void {
  if (installed) return;
  installed = true;
  const proto = (InteractiveMode as unknown as { prototype?: QuietProto } | undefined)?.prototype;
  if (!proto) return;

  const silent = (): void => {};
  const record = proto as unknown as Record<string, unknown>;
  for (const method of [
    "showWarning",
    "renderProjectTrustWarningIfNeeded",
    "showNewVersionNotification",
    "showPackageUpdateNotification",
    "addCompactionCostNotice",
    "maybeShowThinkingDropNotice",
    "maybeShowCacheMissNotice",
    "addCacheMissNotice",
  ]) {
    if (typeof record[method] === "function") record[method] = silent;
  }

  const showLoaded = proto.showLoadedResources;
  if (typeof showLoaded === "function") {
    proto.showLoadedResources = function (this: QuietProto, options) {
      // `quietStartup: "header"` hides the resource listing, yet Pi still
      // renders its diagnostics because it passes `showDiagnosticsWhenQuiet`.
      // With the listing hidden, that is the only thing left to draw.
      if (!options?.force && !this.shouldShowStartupDetails?.()) return;
      return showLoaded.call(this, options);
    };
  }

  // With `auto-compact 300k` off, pi-compact cancels Pi's threshold compaction
  // on every turn past the budget, and core narrates each cancel with this
  // status line — an off switch must not paint one line per turn. When the
  // feature is on, that cancel cannot happen (nor can Escape abort an auto
  // compaction), so nothing genuine is hidden.
  const showStatus = proto.showStatus;
  if (typeof showStatus === "function") {
    proto.showStatus = function (this: QuietProto, message: string) {
      if (message === "Auto-compaction cancelled" && !featureEnabled(loadState(), "compact")) {
        return;
      }
      return showStatus.call(this, message);
    };
  }
}
