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
    home.packages = lib.optional (cfg.package != null) cfg.package;

    home.file.".pi/agent/AGENTS.md".source = self + "/src/agent/AGENTS.md";
    home.file.".pi/agent/settings.json".source = self + "/src/agent/settings.json";
    home.file.".pi/agent/themes/yugen-ash.json".source =
      self + "/src/agent/themes/yugen-ash.json";
  };
}
