{
  description = "Python package with flakes and devenv";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils, ... }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
        python = pkgs.python312;
        pythonEnv = python.withPackages (ps: [ ps.requests ps.pytest ]);
      in
      {
        # Inside eachDefaultSystem the system is already the outer attribute,
        # so the outputs stay packages.<system>.default, not
        # packages.<system>.<system>.default.
        packages.default = pythonEnv;

        apps.default = {
          type = "app";
          program = "${pythonEnv}/bin/python";
        };

        # A plain mkShell instead of devenv's flake shell: that shell pulls
        # devenv's task and test machinery (devenv-tasks, built from devenv's
        # own locked nixpkgs through a fixed-output fetch) into enterShell,
        # which makes `nix flake check --no-build` fail in a store that has
        # never built devenv, even though the shell itself would work.
        # devenv.nix and devenv.yaml stay for people who use the devenv CLI.
        devShells.default = pkgs.mkShell {
          packages = [ pythonEnv pkgs.poetry ];
        };

        checks.test = pkgs.runCommand "python-pkg-test" {
          nativeBuildInputs = [ pythonEnv ];
        } ''
          python -c "import requests, pytest"
          touch $out
        '';
      }
    );
}
