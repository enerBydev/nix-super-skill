{
  description = "Go microservice with flakes and devenv";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
    flake-utils.url = "github:numtide/flake-utils";
    devenv.url = "github:cachix/devenv";
    devenv.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { self, nixpkgs, flake-utils, devenv, ... }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
      in
      {
        packages.${system}.default = pkgs.go_1_22;

        apps.${system}.default = {
          type = "app";
          program = "${pkgs.go_1_22}/bin/go";
          args = [ "run" "main.go" ];
        };

        devShells.${system}.default = devenv.lib.mkShell {
          modules = [ ./devenv.nix ];
        };

        checks.${system} = {
          build = pkgs.runCommand "build" { } "go build";
          test = pkgs.runCommand "test" { } "go test ./...";
          lint = pkgs.runCommand "lint" { } "golangci-lint run";
        };
      }
    );
}