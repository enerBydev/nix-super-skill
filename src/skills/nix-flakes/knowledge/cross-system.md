# Cross-System Flakes

Building and deploying flakes for multiple platforms.

## Supported Systems

| System | Platform | Description |
|--------|----------|-------------|
| `x86_64-linux` | Linux x86_64 | Standard 64-bit Linux |
| `aarch64-linux` | Linux ARM64 | Raspberry Pi, AWS Graviton |
| `x86_64-darwin` | macOS Intel | Intel Macs |
| `aarch64-darwin` | macOS Apple Silicon | M1/M2/M3 Macs |
| `i686-linux` | Linux 32-bit | Legacy 32-bit |
| `armv7l-linux` | Linux ARMv7 | Older ARM boards |
| `riscv64-linux` | Linux RISC-V | Emerging architecture |

## Multi-System Outputs

### Using flake-utils

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils, ... }:
    flake-utils.lib.eachDefaultSystem (system:
      let pkgs = nixpkgs.legacyPackages.${system};
      in {
        packages.my-app = pkgs.callPackage ./pkgs/my-app { };
        devShells.default = pkgs.mkShell { };
        checks.test = pkgs.runCommand "test" { } "cargo test";
      }
    );
}
```

### Using flake-parts

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
    flake-parts.url = "github:hercules-ci/flake-parts";
  };

  outputs = { self, nixpkgs, flake-parts, ... }:
    flake-parts.lib.mkFlake { inherit self nixpkgs; } (
      { pkgs, system, ... }: {
        imports = [ ./flake-modules ];
        perSystem = { config, pkgs, system, ... }: {
          packages.my-app = pkgs.callPackage ./pkgs/my-app { };
          devShells.default = pkgs.mkShell { };
          checks.test = pkgs.runCommand "test" { } "cargo test";
        };
      }
    );
}
```

## Cross-Compilation

### Building for different target

```nix
# pkgs/my-app/default.nix
{ stdenv, fetchurl, pkg-config, openssl, ... }:
stdenv.mkDerivation {
  pname = "my-app";
  version = "1.0.0";
  src = fetchurl { ... };
  nativeBuildInputs = [ pkg-config ];
  buildInputs = [ openssl ];
}
```

### Cross-compiling NixOS

```nix
# flake.nix
{
  outputs = { self, nixpkgs, ... }:
    let pkgsArm64 = nixpkgs.lib.nixpkgsFor { system = "aarch64-linux"; }.pkgs;
    in {
      nixosConfigurations.raspberry-pi = pkgsArm64.lib.nixosSystem {
        system = "aarch64-linux";
        modules = [ ./hosts/raspberry-pi.nix ];
      };
    };
}
```

## CI/CD for Multi-System

### GitHub Actions

```yaml
name: CI
on: [push, pull_request]
jobs:
  build:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        system: [x86_64-linux, aarch64-linux]
    steps:
      - uses: actions/checkout@v4
      - uses: DeterminateSystems/nix-installer-action@v12
      - name: Build
        run: nix build .#packages.${{ matrix.system }}.my-app
```

### Using cachix

```nix
{
  nixConfig = {
    substituters = [ "https://cache.nixos.org" "https://mycache.cachix.org" ];
    trusted-public-keys = [ "cache.nixos.org-1:..." "mycache.cachix.org-1:..." ];
  };
}
```

## Best Practices

1. Test on all target platforms using CI
2. Use `flake-utils` or `flake-parts` to avoid boilerplate
3. Separate `nativeBuildInputs` / `buildInputs` for cross-compilation
4. Use `lib.optional` for platform-specific deps
5. Configure remote builders for slow architectures
6. Cache aggressively with cachix