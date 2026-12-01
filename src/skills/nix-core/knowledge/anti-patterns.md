# Nix Anti-Patterns

Common mistakes and how to avoid them.

## 1. Using `rec` Unnecessarily

**Bad:**
```nix
rec {
  x = 1;
  y = x + 1;
}
```

**Good:**
```nix
let
  x = 1;
  y = x + 1;
in { x = x; y = y; }
```

**Why:** `rec` creates a fixed point, making evaluation order unclear and preventing some optimizations. Use `let` bindings instead.

## 2. Using `with pkgs;` at Top Level

**Bad:**
```nix
{ pkgs }: with pkgs; {
  myPackage = stdenv.mkDerivation { ... };
}
```

**Good:**
```nix
{ pkgs }: {
  myPackage = pkgs.stdenv.mkDerivation { ... };
}
```

**Why:** Pollutes namespace, makes it unclear where identifiers come from, breaks tooling.

## 3. Using `import <nixpkgs> {}` in Modules

**Bad:**
```nix
{ config, ... }: {
  myPackage = (import <nixpkgs> {}).myPackage;
}
```

**Good:**
```nix
{ config, pkgs, ... }: {
  myPackage = pkgs.myPackage;
}
```

**Why:** Creates separate nixpkgs instance, breaks overlays, wastes evaluation time.

## 4. Using `builtins.currentSystem` in Packages

**Bad:**
```nix
{ stdenv, fetchurl }:
stdenv.mkDerivation {
  name = "foo";
  src = fetchurl { url = "..."; };
  # Don't do this:
  system = builtins.currentSystem;
}
```

**Good:**
```nix
{ stdenv, fetchurl }:
stdenv.mkDerivation {
  name = "foo";
  src = fetchurl { url = "..."; };
  # System is handled by nixpkgs infrastructure
}
```

**Why:** Packages should be system-agnostic; nixpkgs handles cross-compilation via `callPackage`.

## 5. Throwing Errors for Validation

**Bad:**
```nix
{ config, lib, ... }:
if config.myOption.enable && config.myOption.port < 1024 then
  builtins.abort "Port must be >= 1024"
else
  { }
```

**Good:**
```nix
{ config, lib, ... }:
{
  options.myOption = lib.mkOption {
    type = lib.types.submodule {
      enable = lib.mkEnableOption "my service";
      port = lib.mkOption {
        type = lib.types.port;
        default = 8080;
      };
    };
  };
}
```

**Why:** Use the module system's type checking (`lib.types.port`, `lib.types.int`, custom `check` function).

## 6. Using `throw`/`abort` Instead of Types

**Bad:**
```nix
myFunc = x:
  if builtins.isInt x then x * 2
  else builtins.throw "Expected integer";
```

**Good:**
```nix
myFunc = x:
  if builtins.isInt x then x * 2
  else builtins.abort "Expected integer";  # Still not great

# Better: use module system for validation
# Or document the contract clearly
```

**Why:** Nix is not a runtime-typed language; use module system types for configuration validation.

## 7. Mutable-Like Patterns

**Bad:**
```nix
let
  x = 1;
  x = x + 1;  # Shadows, doesn't mutate!
in x
```

**Good:**
```nix
let
  x = 1;
  y = x + 1;
in y
```

**Why:** Nix is purely functional; there is no mutation. Shadowing creates confusion.

## 8. Overusing `//` (Merge) for Config

**Bad:**
```nix
config = lib.mkMerge [
  { services.nginx.enable = true; }
  { services.nginx.enable = false; }  # Last wins, confusing
];
```

**Good:**
```nix
config = {
  services.nginx.enable = lib.mkForce true;  # Explicit override
  # Or use mkIf:
  services.nginx.enable = lib.mkIf condition true;
};
```

**Why:** `//` is last-wins; use `mkForce`, `mkDefault`, `mkIf` for explicit precedence.

## 9. Not Using `callPackage`

**Bad:**
```nix
# In all-packages.nix
myPackage = import ./my-package.nix { inherit stdenv fetchurl; };
```

**Good:**
```nix
# In all-packages.nix
myPackage = callPackage ./my-package.nix { };
```

**Why:** `callPackage` auto-injects dependencies from nixpkgs, supports overlays, enables cross-compilation.

## 10. Hardcoding Versions in Package Names

**Bad:**
```nix
{ stdenv, fetchurl }:
stdenv.mkDerivation {
  name = "foo-1.2.3";  # Version in name
  version = "1.2.3";   # And again here
  src = fetchurl { url = "https://example.com/foo-1.2.3.tar.gz"; };
}
```

**Good:**
```nix
{ stdenv, fetchurl }:
stdenv.mkDerivation {
  pname = "foo";
  version = "1.2.3";
  src = fetchurl { url = "https://example.com/foo-${version}.tar.gz"; };
}
```

**Why:** Use `pname` + `version` so `name` is computed automatically, enabling `overrideAttrs` to change version.

## 11. Using `let` in `mkDerivation` Args

**Bad:**
```nix
stdenv.mkDerivation {
  let
    myFlag = "--enable-foo";
  in {
    configureFlags = [ myFlag ];
  }
}
```

**Good:**
```nix
stdenv.mkDerivation {
  configureFlags = [ "--enable-foo" ];
  # Or if complex:
  configureFlags = (let myFlag = "--enable-foo"; in [ myFlag ]);
}
```

**Why:** `mkDerivation` expects an attribute set, not a `let` expression.

## 12. Ignoring `overrideAttrs` Pattern

**Bad:**
```nix
# Package defines everything inline
stdenv.mkDerivation {
  name = "foo";
  configureFlags = [ "--disable-bar" ];
}
```

**Good:**
```nix
# Package provides sensible defaults
stdenv.mkDerivation {
  pname = "foo";
  version = "1.0";
  configureFlags = [ "--enable-bar" ];
}

# User can override:
# pkgs.foo.overrideAttrs (old: { configureFlags = [ "--disable-bar" ]; })
```

**Why:** Enables customization without forking.

## 13. Using `lib.mkDefault` Incorrectly

**Bad:**
```nix
options.foo = lib.mkOption {
  type = lib.types.str;
  default = lib.mkDefault "bar";  # Wrong: mkDefault for top-level
};
```

**Good:**
```nix
options.foo = lib.mkOption {
  type = lib.types.str;
  default = "bar";  # Direct value
};

# mkDefault is for nested options:
options.foo.bar = lib.mkOption {
  type = lib.types.str;
  default = lib.mkDefault "baz";  # Can be overridden by parent
};
```

**Why:** `mkDefault` is for defaults that can be overridden by parent modules.

## 14. Not Using `lib.mkIf` for Conditional Config

**Bad:**
```nix
config = if cfg.enable then { service = { enable = true; }; } else { };
```

**Good:**
```nix
config = {
  service.enable = lib.mkIf cfg.enable true;
};
```

**Why:** `mkIf` properly merges with other config, handles `lib.mkForce`, works with module system.

## 15. Circular Dependencies in Overlays

**Bad:**
```nix
self: super: {
  foo = super.bar.override { ... };
  bar = super.foo.override { ... };  # Circular!
}
```

**Good:**
```nix
self: super: {
  foo = super.foo.override { ... };
  bar = super.bar.override { ... };
  # Or use final/previous pattern:
  # final: prev: { ... }
}
```

**Why:** Overlays must not create cycles; use `final` (result) and `prev` (before this overlay) correctly.

## 16. Using `import ./file.nix` Without Arguments

**Bad:**
```nix
myModule = import ./my-module.nix;
```

**Good:**
```nix
myModule = import ./my-module.nix { config, lib, pkgs, ... };
```

**Why:** Modules expect `config`, `lib`, `pkgs`, `modulesPath`, etc. Passing them ensures proper evaluation.

## 17. Not Pinning nixpkgs in Flakes

**Bad:**
```nix
inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
```

**Good:**
```nix
inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
# Or pin to specific commit:
# inputs.nixpkgs.url = "github:NixOS/nixpkgs/abc123...";
```

**Why:** Unpinned inputs break reproducibility; flakes are meant to be locked.

## 18. Using `nix-shell` Instead of `devenv`/`nix develop`

**Bad:**
```bash
nix-shell -p python3 nodejs
```

**Good:**
```bash
nix develop  # For flake-based projects
# or
devenv shell  # For devenv projects
```

**Why:** `nix-shell` is legacy; `nix develop` and `devenv` provide better integration, caching, and reproducibility.

## 19. Not Using `lib.types` for Options

**Bad:**
```nix
options.myOption = { type = "string"; default = "foo"; };
```

**Good:**
```nix
options.myOption = lib.mkOption {
  type = lib.types.str;
  default = "foo";
  description = "My option";
  example = "bar";
};
```

**Why:** Proper types enable validation, documentation generation, and tooling support.

## 20. Ignoring `lib.cleanupHooks` and `lib.fixupHooks`

**Bad:**
```nix
stdenv.mkDerivation {
  installPhase = ''
    make install
    # Manual cleanup
    rm -rf $out/share/doc
  '';
}
```

**Good:**
```nix
stdenv.mkDerivation {
  # Use hooks for common tasks
  # Don't install docs in first place:
  configureFlags = [ "--disable-documentation" ];
  # Or use fixupPhase:
  fixupPhase = ''
    rm -rf $out/share/doc
  '';
}
```

**Why:** Hooks compose better, are more predictable, and work with sandboxing.

## Summary Checklist

- [ ] No unnecessary `rec`
- [ ] No `with pkgs;` at top level
- [ ] No `import <nixpkgs> {}` in modules
- [ ] No `builtins.currentSystem` in packages
- [ ] Validation via `lib.types`, not `abort`
- [ ] No mutation-like patterns
- [ ] Use `mkForce`/`mkIf`/`mkDefault` correctly
- [ ] Use `callPackage` for packages
- [ ] Use `pname` + `version`, not `name` with version
- [ ] No `let` in `mkDerivation` args
- [ ] Packages use `overrideAttrs` pattern
- [ ] No circular overlay dependencies
- [ ] Modules receive proper arguments
- [ ] Flake inputs are pinned
- [ ] Use `nix develop`/`devenv`, not `nix-shell`
- [ ] Options use `lib.mkOption` with `lib.types`
- [ ] Use standard hooks instead of manual phases