# Flake Schema Reference

Complete reference for `flake.nix` structure.

## Top-Level Structure

```nix
{
  description = "A short description of the flake";

  # Inputs (dependencies)
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
    utils.url = "github:numtide/flake-utils";
    # Private input
    my-private-input = {
      url = "github:myorg/private-repo";
      token = "github-token";  # or use git credentials
    };
  };

  # Outputs function
  outputs = { self, nixpkgs, utils, ... }@inputs: {
    # Flake outputs go here
  };

  # Optional: nixConfig for this flake
  nixConfig = {
    experimental-features = "flakes nix-command ca-derivations";
    substituters = [ "https://cache.nixos.org" "https://my-cache.cachix.org" ];
    trusted-public-keys = [ "cache.nixos.org-1:..." "my-cache.cachix.org-1:..." ];
  };
}
```

## Inputs Specification

### Input Types

| Type | URL Format | Example |
|------|------------|---------|
| GitHub | `github:owner/repo/ref` | `github:NixOS/nixpkgs/nixos-24.11` |
| GitLab | `gitlab:owner/repo/ref` | `gitlab:myorg/myrepo/main` |
| Git | `git+https://host/path.git?ref=branch` | `git+https://github.com/user/repo.git?ref=main` |
| Mercurial | `hg+https://host/path?rev=rev` | `hg+https://hg.example.com/repo?rev=tip` |
| Directory | `path:/absolute/path` | `path:/home/user/my-flake` |
| File | `file:///absolute/path` | `file:///home/user/flake.nix` |
| Tarball | `tarball+https://host/file.tar.gz` | `tarball+https://github.com/user/repo/archive/main.tar.gz` |
| Indirect | `indirect:flake-name` | `indirect:nixpkgs` (deprecated) |

### Input Attributes

```nix
inputs.my-input = {
  url = "github:owner/repo/branch";  # Required
  
  # Optional attributes
  flake = true;          # Input is a flake (default: auto-detect)
  rev = "abc123...";     # Pin to specific revision
  revCount = 123;        # For GitHub: number of commits
  ref = "branch-name";   # Branch/tag name
  submodules = true;     # Fetch submodules (default: false)
  shallow = false;       # Shallow clone (default: false)
  
  # For non-flake inputs
  type = "git";          # Force input type
  
  # Inputs of this input (transitive)
  inputs.my-sub-input = { ... };
  
  # Override input's inputs
  inputs.nixpkgs.follows = "nixpkgs";  # Use same nixpkgs as root
};
```

### Input Pinning (flake.lock)

```json
{
  "nodes": {
    "nixpkgs": {
      "locked": {
        "lastModified": 1704067200,
        "narHash": "sha256-...",
        "owner": "NixOS",
        "repo": "nixpkgs",
        "rev": "abc123...",
        "type": "github"
      },
      "original": {
        "owner": "NixOS",
        "ref": "nixos-24.11",
        "repo": "nixpkgs",
        "type": "github"
      }
    }
  },
  "root": "root",
  "version": 7
}
```

## Outputs Schema

### Required Outputs

```nix
outputs = { self, nixpkgs, ... }: {
  # For nix build
  packages."x86_64-linux".my-package = ...;
  
  # For nix run
  apps."x86_64-linux".my-app = {
    type = "app";
    program = "${self.packages.x86_64-linux.my-package}/bin/my-app";
  };
  
  # For nix develop
  devShells."x86_64-linux".default = ...;
  
  # For nixos-rebuild
  nixosConfigurations.my-host = nixpkgs.lib.nixosSystem {
    system = "x86_64-linux";
    modules = [ ./configuration.nix ];
  };
  
  # For home-manager
  homeConfigurations."user@host" = home-manager.lib.homeManagerConfiguration {
    pkgs = nixpkgs;
    modules = [ ./home.nix ];
  };
  
  # For nix flake check
  checks."x86_64-linux".my-test = ...;
  
  # For nix flake show
  formatter."x86_64-linux" = ...;
  
  # Legacy (nix-env, nix-shell)
  legacyPackages."x86_64-linux" = nixpkgs.legacyPackages."x86_64-linux";
  
  # Overlays
  overlays.default = final: prev: { ... };
  
  # Lib functions
  lib = nixpkgs.lib;
};
```

### Output Categories

| Category | Purpose | Access |
|----------|---------|--------|
| `packages` | Buildable packages | `nix build .#pkg` |
| `apps` | Runnable applications | `nix run .#app` |
| `devShells` | Development shells | `nix develop .#shell` |
| `nixosConfigurations` | NixOS systems | `nixos-rebuild --flake .#host` |
| `homeConfigurations` | Home Manager configs | `home-manager switch --flake .#user@host` |
| `checks` | Build-time checks/tests | `nix flake check` |
| `formatter` | Code formatter | `nix fmt` |
| `overlays` | nixpkgs overlays | `nixpkgs.overlays = [ self.overlays.default ];` |
| `lib` | Utility functions | `self.lib.someFunc` |
| `legacyPackages` | Compatibility | `nix-env -f . -i pkg` |

### Per-System Outputs

All categories (except `overlays`, `lib`, `legacyPackages`) are keyed by system:

```nix
packages = {
  "x86_64-linux" = { ... };
  "aarch64-linux" = { ... };
  "x86_64-darwin" = { ... };
  "aarch64-darwin" = { ... };
};
```

### Using `flake-utils` for Cross-System

```nix
outputs = { self, nixpkgs, utils, ... }: 
  utils.lib.eachSystem [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ]
    (system: let
      pkgs = nixpkgs.legacyPackages.${system};
    in {
      packages.my-package = pkgs.callPackage ./pkgs/my-package { };
      devShells.default = pkgs.mkShell { ... };
      checks.test = pkgs.runCommand "test" { } "cargo test";
    });
```

## Complete Example

```nix
{
  description = "My awesome project";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
    flake-utils.url = "github:numtide/flake-utils";
    flake-parts.url = "github:hercules-ci/flake-parts";
    devenv.url = "github:cachix/devenv";
    
    # Private input with token
    secrets.url = "github:myorg/secrets";
    secrets.flake = false;
  };

  outputs = { self, nixpkgs, flake-utils, flake-parts, devenv, secrets, ... }:
    flake-parts.lib.mkFlake { inherit self nixpkgs flake-utils devenv; } (
      { pkgs, ... }: {
        imports = [ ./flake-modules ];
        
        perSystem = { config, pkgs, system, ... }: {
          packages.my-app = pkgs.callPackage ./pkgs/my-app { };
          
          devShells.default = pkgs.mkShell {
            buildInputs = [ config.packages.my-app pkgs.cargo pkgs.rust-analyzer ];
          };
          
          checks.test = pkgs.runCommand "test" { } ''
            cargo test --manifest-path ${config.packages.my-app}/Cargo.toml
          '';
        };
      }
    );

  nixConfig = {
    experimental-features = "flakes nix-command ca-derivations";
    substituters = [ "https://cache.nixos.org" "https://mycache.cachix.org" ];
    trusted-public-keys = [ "cache.nixos.org-1:..." "mycache.cachix.org-1:..." ];
  };
}
```

## Flake Commands

| Command | Description |
|---------|-------------|
| `nix flake init -t template` | Create new flake from template |
| `nix flake show [flake]` | Show flake outputs |
| `nix flake check [flake]` | Verify flake evaluates and builds |
| `nix flake update [flake]` | Update lock file |
| `nix flake lock [flake]` | Update lock file (alias) |
| `nix flake metadata [flake]` | Show flake metadata (JSON) |
| `nix flake archive [flake]` | Create tarball of flake |
| `nix flake clone [flake] dest` | Clone flake to directory |
| `nix build .#output` | Build output |
| `nix run .#output` | Run app |
| `nix develop .#shell` | Enter dev shell |
| `nix fmt` | Format with formatter output |
| `nixos-rebuild switch --flake .#host` | Deploy NixOS config |

## Best Practices

1. **Pin nixpkgs** - Use specific branch/commit: `github:NixOS/nixpkgs/nixos-24.11`
2. **Use `follows`** - Share nixpkgs across inputs: `inputs.utils.inputs.nixpkgs.follows = "nixpkgs";`
3. **Use `flake-utils` or `flake-parts`** - Reduce boilerplate for multi-system
4. **Separate modules** - Put NixOS/home-manager configs in separate files
5. **Document outputs** - Add descriptions to packages/apps
6. **Use `nixConfig`** - Configure substituters, trusted keys per-flake
7. **Lock file in git** - Commit `flake.lock` for reproducibility
8. **Test with `nix flake check`** - Run in CI before merge