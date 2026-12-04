{
  description = "qFioofa Pi configuration — Home Manager module";

  outputs = { self }: {
    # Deploys the agent config into ~/.pi/agent without touching Pi runtime
    # state (sessions, auth, logs). Enable with:
    #   programs.qfioofa-pi.enable = true;
    homeManagerModules.default = import ./nix/hm-module.nix { inherit self; };
    homeManagerModules.qfioofa-pi = self.homeManagerModules.default;
  };
}
