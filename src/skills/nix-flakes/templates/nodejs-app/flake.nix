{
  description = "Node.js application with flakes and devenv";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
    flake-utils.url = "github:numtide/flake-utils";
    node2nix.url = "github:svix/node2nix";
    devenv.url = "github:cachix/devenv";
    devenv.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { self, nixpkgs, flake-utils, devenv, ... }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
      in
      {
        packages.${system}.default = pkgs.nodePackages.create-react-app;

        apps.${system}.default = {
          type = "app";
          program = "${pkgs.nodejs}/bin/node";
          args = [ "src/index.js" ];
        };

        devShells.${system}.default = devenv.lib.mkShell {
          modules = [ ./devenv.nix ];
        };

        checks.${system} = {
          build = pkgs.runCommand "build" { } ''
            npm run build
          '';
          test = pkgs.runCommand "test" { } ''
            npm test
          '';
          lint = pkgs.runCommand "lint" { } ''
            npm run lint
          '';
        };
      }
    );
}