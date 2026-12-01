{
  description = "NixOS module with tests and documentation";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
    flake-utils.url = "github:numtide/flake-utils";
    nixos-hardware.url = "github:NixOS/nixos-hardware";
  };

  outputs = { self, nixpkgs, flake-utils, nixos-hardware, ... }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
      in
      {
        nixosModules.default = { config, lib, pkgs, ... }: {
          options.my-service = {
            enable = lib.mkEnableOption "my-service";
            port = lib.mkOption {
              type = lib.types.port;
              default = 8080;
              description = "Port to listen on";
            };
          };

          config = lib.mkIf config.my-service.enable {
            systemd.services.my-service = {
              description = "My Service";
              wantedBy = [ "multi-user.target" ];
              after = [ "network.target" ];
              serviceConfig = {
                ExecStart = "${pkgs.my-service}/bin/my-service --port ${toString config.my-service.port}";
              };
            };
          };
        };

        checks.${system} = {
          test = pkgs.runCommand "test" { } ''
            nixos-rebuild test -I nixos-config=${./configuration.nix}
          '';
        };
      }
    );
}