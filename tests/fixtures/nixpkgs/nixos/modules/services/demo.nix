{ config, lib, pkgs, ... }:
with lib;
{
  options.services.demo = {
    enable = mkEnableOption "demo service";

    port = mkOption {
      type = types.port;
      default = 8080;
      description = "Port used by the demo service.";
    };

    package = mkPackageOption pkgs "demo" { };
  };

  options.services.demo.nested = {
    label = mkOption {
      type = types.str;
      default = "demo";
      description = ''
        Label for the demo service.
      '';
    };
  };

  config = mkIf config.services.demo.enable {
    # This assignment is configuration, not an option declaration.
    services.demo.port = 9090;
  };
}
