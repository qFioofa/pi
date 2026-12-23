# Home Manager module for the qFioofa Pi configuration.
#
# Usage (flakes):
#
#   imports = [ pi-config.homeManagerModules.default ];
#   programs.qfioofa-pi.enable = true;
#
# Only declarative files are linked. Pi keeps sessions, auth and logs under
# ~/.pi/agent, so the directory itself must stay writable.
{ self }:
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.programs.qfioofa-pi;
in
{
  options.programs.qfioofa-pi = {
    enable = lib.mkEnableOption "the qFioofa Pi configuration";

    package = lib.mkOption {
      type = lib.types.nullOr lib.types.package;
      default = null;
      defaultText = lib.literalExpression "null";
      description = ''
        Pi package to install alongside the config. Leave null (the default)
        to manage only the config files and run Pi from another profile,
        for example `nix run github:earendil-works/pi/stable`.
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    home.packages = lib.optional (cfg.package != null) cfg.package ++ [ pkgs.plantuml ];

    # Pi core draws an "Update Available" card into the chat when pi.dev
    # reports a newer release than the running binary. The version here is
    # pinned by the flake/profile, so that card is only noise; settings.json
    # has no key for it and the supported switch is the env var (the other
    # one, PI_OFFLINE=1, would also stop model catalog refreshes). Extension
    # package notices stay quiet by construction: every entry in
    # settings.json pins an exact npm version, and Pi skips pinned packages.
    home.sessionVariables.PI_SKIP_VERSION_CHECK = "1";

    # force = true so activation replaces symlinks left by scripts/deploy.sh;
    # otherwise Home Manager refuses to clobber them and the switch fails.
    home.file.".pi/agent/AGENTS.md" = { source = self + "/src/agent/AGENTS.md"; force = true; };
    home.file.".pi/agent/settings.json" = { source = self + "/src/agent/settings.json"; force = true; };
    home.file.".pi/agent/models.json" = { source = self + "/src/agent/models.json"; force = true; };
    home.file.".pi/agent/mcp.json" = { source = self + "/src/agent/mcp.json"; force = true; };
    home.file.".pi/agent/keybindings.json" = { source = self + "/src/agent/keybindings.json"; force = true; };
    home.file.".pi/agent/themes" = { source = self + "/src/agent/themes"; force = true; };

    home.file.".pi/agent/extensions/_shared" = { source = self + "/src/agent/extensions/_shared"; force = true; };
    home.file.".pi/agent/extensions/pi-chat" = { source = self + "/src/agent/extensions/pi-chat"; force = true; };
    home.file.".pi/agent/extensions/pi-copy" = { source = self + "/src/agent/extensions/pi-copy"; force = true; };
    home.file.".pi/agent/extensions/pi-board" = { source = self + "/src/agent/extensions/pi-board"; force = true; };
    home.file.".pi/agent/extensions/pi-trim" = { source = self + "/src/agent/extensions/pi-trim"; force = true; };
    home.file.".pi/agent/extensions/pi-messages" = { source = self + "/src/agent/extensions/pi-messages"; force = true; };
    home.file.".pi/agent/extensions/pi-model" = { source = self + "/src/agent/extensions/pi-model"; force = true; };
    home.file.".pi/agent/extensions/pi-continue" = { source = self + "/src/agent/extensions/pi-continue"; force = true; };
    home.file.".pi/agent/extensions/pi-compact" = { source = self + "/src/agent/extensions/pi-compact"; force = true; };
    home.file.".pi/agent/extensions/pi-name" = { source = self + "/src/agent/extensions/pi-name"; force = true; };
    home.file.".pi/agent/extensions/pi-history" = { source = self + "/src/agent/extensions/pi-history"; force = true; };
    home.file.".pi/agent/extensions/pi-skill" = { source = self + "/src/agent/extensions/pi-skill"; force = true; };
    home.file.".pi/agent/extensions/pi-guard" = { source = self + "/src/agent/extensions/pi-guard"; force = true; };
    home.file.".pi/agent/extensions/pi-sandbox" = { source = self + "/src/agent/extensions/pi-sandbox"; force = true; };
    home.file.".pi/agent/extensions/pi-float" = { source = self + "/src/agent/extensions/pi-float"; force = true; };
    home.file.".pi/agent/agents" = { source = self + "/src/agent/agents"; force = true; };
    home.file.".pi/agent/subagents.json" = { source = self + "/src/agent/subagents.json"; force = true; };
    home.file.".pi/agent/pi-lsp.json" = { source = self + "/src/agent/pi-lsp.json"; force = true; };
    # The orchestrator reads its own home next to the agent dir: ~/.pi/workflows.
    # Only the declarative files are linked; saved runs, journals and project
    # state stay writable.
    home.file.".pi/workflows/settings.json" = { source = self + "/src/agent/workflows/settings.json"; force = true; };
    home.file.".pi/workflows/model-tiers.json" = { source = self + "/src/agent/workflows/model-tiers.json"; force = true; };
    home.file.".pi/agent/skills" = { source = self + "/src/agent/skills"; force = true; };
    home.file.".pi/agent/prompts" = { source = self + "/src/agent/prompts"; force = true; };
  };
}
