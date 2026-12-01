{
  description = "Python package with flakes and devenv";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
    flake-utils.url = "github:numtide/flake-utils";
    poetry2nix.url = "github:nix-community/poetry2nix";
    poetry2nix.inputs.nixpkgs.follows = "nixpkgs";
    devenv.url = "github:cachix/devenv";
    devenv.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { self, nixpkgs, flake-utils, poetry2nix, devenv, ... }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
        python = pkgs.python312;
      in
      {
        packages.${system}.default = python.withPackages (ps: [
          ps.requests
          ps.pytest
        ]);

        apps.${system}.default = {
          type = "app";
          program = "${python}/bin/python";
          args = [ "-m" "mypkg" ];
        };

        devShells.${system}.default = devenv.lib.mkShell {
          modules = [ ./devenv.nix ];
        };

        checks.${system} = {
          test = pkgs.runCommand "test" { } ''
            pytest
          '';
          lint = pkgs.runCommand "lint" { } ''
            ruff check
          '';
          format = pkgs.runCommand "format" { } ''
            ruff format --check
          '';
        };
      }
    );
}