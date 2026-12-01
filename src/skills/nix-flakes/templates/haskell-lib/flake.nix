{
  description = "Haskell library with flakes and devenv";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
    flake-utils.url = "github:numtide/flake-utils";
    haskell-nix.url = "github:input-output-hk/haskell.nix";
    devenv.url = "github:cachix/devenv";
    devenv.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { self, nixpkgs, flake-utils, haskell-nix, devenv, ... }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = haskell-nix.legacyPackages.${system};
      in
      {
        packages.${system}.default = pkgs.haskellPackages.ghc;

        apps.${system}.default = {
          type = "app";
          program = "${pkgs.haskellPackages.ghc}/bin/ghc";
          args = [ "-e" "main" ];
        };

        devShells.${system}.default = devenv.lib.mkShell {
          modules = [ ./devenv.nix ];
        };

        checks.${system} = {
          build = pkgs.runCommand "build" { } "cabal build";
          test = pkgs.runCommand "test" { } "cabal test";
          haddock = pkgs.runCommand "haddock" { } "cabal haddock";
        };
      }
    );
}