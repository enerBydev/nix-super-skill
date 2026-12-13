{
  description = "Python package with flakes and devenv";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
    flake-utils.url = "github:numtide/flake-utils";
    devenv.url = "github:cachix/devenv";
    devenv.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { self, nixpkgs, flake-utils, devenv, ... }:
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

        devShells.default = devenv.lib.mkShell {
          inherit pkgs;
          inputs = { inherit nixpkgs; };
          modules = [
            ./devenv.nix
            # devenv reads $PWD in a pure evaluation, where it is unset; pin the
            # project root so the devShell does not fail with "devenv was not
            # able to determine the current directory".
            { devenv.root = toString ./.; }
          ];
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
