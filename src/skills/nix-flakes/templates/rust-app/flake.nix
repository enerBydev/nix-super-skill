{
  description = "Rust application with flakes and devenv";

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
        packages.${system}.default = rust-overlay-pkgs.latest.rustc;

        apps.${system}.default = {
          type = "app";
          program = "${pkgs.cargo}/bin/cargo";
          args = [ "run" ];
        };

        devShells.${system}.default = devenv.lib.mkShell {
          modules = [ ./devenv.nix ];
        };

        checks.${system} = {
          build = pkgs.callPackage ./pkgs/rust-app { };
          test = pkgs.runCommand "test" { } ''
            cargo test
          '';
          clippy = pkgs.runCommand "clippy" { } ''
            cargo clippy -- -D warnings
          '';
          fmt = pkgs.runCommand "fmt" { } ''
            cargo fmt --check
          '';
        };
      }
    );
}