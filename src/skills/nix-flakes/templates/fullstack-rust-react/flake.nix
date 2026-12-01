{
  description = "Fullstack Rust (Axum) + React (Vite) with shared types";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
    flake-utils.url = "github:numtide/flake-utils";
    rust-overlay.url = "github:oxalica/rust-overlay";
    rust-overlay.inputs.nixpkgs.follows = "nixpkgs";
    devenv.url = "github:cachix/devenv";
    devenv.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { self, nixpkgs, flake-utils, rust-overlay, devenv, ... }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
        rust-overlay-pkgs = import rust-overlay {
          inherit system pkgs;
        };
      in
      {
        packages.${system}.default = pkgs.mkShell {
          buildInputs = with pkgs; [
            cargo
            rustc
            rust-analyzer
            nodejs
            pnpm
          ];
        };

        apps.${system}.backend = {
          type = "app";
          program = "${pkgs.cargo}/bin/cargo";
          args = [ "run" "--manifest-path" "backend/Cargo.toml" ];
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
            cargo test --manifest-path backend/Cargo.toml
          '';
          frontend-build = pkgs.runCommand "frontend-build" { } ''
            pnpm --dir frontend build
          '';
        };
      }
    );
}