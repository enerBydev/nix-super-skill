{
  description = "Minimal nixpkgs package";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils, ... }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
      in
      {
        packages.${system}.default = pkgs.stdenv.mkDerivation {
          pname = "my-package";
          version = "1.0.0";
          src = ./src;
          buildInputs = [ pkgs.cmake ];
        };

        apps.${system}.default = {
          type = "app";
          program = "${pkgs.my-package}/bin/my-package";
        };

        devShells.${system}.default = pkgs.mkShell {
          buildInputs = [ pkgs.cmake pkgs.gdb ];
        };
      }
    );
}