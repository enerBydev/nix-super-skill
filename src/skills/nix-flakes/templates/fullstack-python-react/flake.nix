{
  description = "Fullstack Python (FastAPI) + React (Vite)";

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
          ps.fastapi
          ps.uvicorn
        ]);

        apps.${system}.backend = {
          type = "app";
          program = "${python}/bin/uvicorn";
          args = [ "backend.main:app" "--reload" ];
        };

        apps.${system}.frontend = {
          type = "app";
          program = "${pkgs.pnpm}/bin/pnpm";
          args = [ "dev" "--dir" "frontend" ];
        };

        devShells.${system}.default = devenv.lib.mkShell {
          modules = [ ./devenv.nix ];
        };

        checks.${system} = {
          backend-test = pkgs.runCommand "backend-test" { } ''
            pytest backend/tests
          '';
          frontend-build = pkgs.runCommand "frontend-build" { } ''
            pnpm --dir frontend build
          '';
        };
      }
    );
}