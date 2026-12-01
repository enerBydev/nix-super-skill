# Flake Outputs as Modules

Using flake outputs with NixOS modules, Home Manager, and custom module systems.

## NixOS Modules from Flakes

### Basic NixOS Configuration

```nix
# flake.nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
    nixos-hardware.url = "github:NixOS/nixos-hardware";
  };

  outputs = { self, nixpkgs, nixos-hardware, ... }: {
    nixosConfigurations.my-laptop = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        ./hosts/my-laptop/configuration.nix
        nixos-hardware.nixosModules.my-laptop-model
        self.nixosModules.my-desktop
      ];
    };
  };
}
```

### Module Definition in Flake

```nix
# flake.nix (or separate file)
{
  outputs = { self, nixpkgs, ... }: {
    nixosModules = {
      my-desktop = { config, lib, pkgs, ... }: {
        options = {
          my-desktop.enable = lib.mkEnableOption "My desktop configuration";
          my-desktop.windowManager = lib.mkOption {
            type = lib.types.oneOf [ "hyprland" "sway" "i3" ];
            default = "hyprland";
            description = "Window manager to use";
          };
        };

        config = lib.mkIf config.my-desktop.enable {
          # Window manager
          programs.hyprland.enable = config.my-desktop.windowManager == "hyprland";
          programs.sway.enable = config.my-desktop.windowManager == "sway";
          
          # Common desktop packages
          environment.systemPackages = with pkgs; [
            firefox
            vscode
            alacritty
          ];
        };
      };
    };
  };
}
```

### Using Module in Configuration

```nix
# hosts/my-laptop/configuration.nix
{ config, pkgs, ... }:
{
  imports = [
    # Hardware config from nixos-hardware
  ];

  # Use flake module
  my-desktop = {
    enable = true;
    windowManager = "hyprland";
  };

  # Rest of config...
}
```

## Home Manager Modules

### Flake with Home Manager

```nix
# flake.nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
    home-manager.url = "github:nix-community/home-manager/release-24.11";
    home-manager.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { self, nixpkgs, home-manager, ... }: {
    homeConfigurations."user@laptop" = home-manager.lib.homeManagerConfiguration {
      pkgs = nixpkgs;
      modules = [
        ./home/user.nix
        self.homeModules.my-config
      ];
    };
  };
}
```

### Home Manager Module in Flake

```nix
{
  outputs = { self, nixpkgs, home-manager, ... }: {
    homeModules = {
      my-config = { config, lib, pkgs, ... }: {
        options = {
          my-config.enable = lib.mkEnableOption "My home config";
          my-config.shell = lib.mkOption {
            type = lib.types.oneOf [ "zsh" "fish" "bash" ];
            default = "zsh";
          };
        };

        config = lib.mkIf config.my-config.enable {
          programs.zsh.enable = config.my-config.shell == "zsh";
          programs.fish.enable = config.my-config.shell == "fish";
          
          home.packages = with pkgs; [
            git
            neovim
            ripgrep
            fd
            bat
          ];
          
          # Dotfiles
          xdg.configFile."nvim/init.lua".source = ./dotfiles/nvim/init.lua;
        };
      };
    };
  };
}
```

## Custom Module Systems

### Using `flake-parts`

```nix
# flake.nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
    flake-parts.url = "github:hercules-ci/flake-parts";
    flake-parts.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { self, nixpkgs, flake-parts, ... }:
    flake-parts.lib.mkFlake { inherit self nixpkgs; } (
      { pkgs, system, ... }: {
        imports = [ ./flake-modules ];
        
        perSystem = { config, pkgs, system, ... }: {
          packages.my-app = pkgs.callPackage ./pkgs/my-app { };
          
          devShells.default = pkgs.mkShell {
            buildInputs = [ config.packages.my-app ];
          };
          
          checks.test = pkgs.runCommand "test" { } ''
            cargo test
          '';
        };
      }
    );
}
```

### Flake Modules Directory

```nix
# flake-modules/default.nix
{ inputs, ... }: {
  imports = [
    ./packages.nix
    ./devshells.nix
    ./checks.nix
    ./nixos.nix
    ./home.nix
  ];
}

# flake-modules/packages.nix
{ pkgs, system, ... }: {
  packages.my-app = pkgs.callPackage ./pkgs/my-app { };
  packages.my-lib = pkgs.callPackage ./pkgs/my-lib { };
}

# flake-modules/devshells.nix
{ config, pkgs, system, ... }: {
  devShells.default = pkgs.mkShell {
    buildInputs = [ config.packages.my-app pkgs.cargo pkgs.rust-analyzer ];
    shellHook = ''
      echo "Welcome to my project!"
    '';
  };
  
  devShells.docs = pkgs.mkShell {
    buildInputs = [ pkgs.mdbook ];
  };
}

# flake-modules/checks.nix
{ config, pkgs, system, ... }: {
  checks = {
    test = pkgs.runCommand "test" { } ''
      cargo test --workspace
    '';
    fmt = pkgs.runCommand "fmt" { } ''
      cargo fmt --check
    '';
    clippy = pkgs.runCommand "clippy" { } ''
      cargo clippy -- -D warnings
    '';
  };
}
```

## Module Arguments

### Standard Module Arguments

```nix
# In NixOS module
{ config, lib, pkgs, modulesPath, ... }:

# In Home Manager module
{ config, lib, pkgs, ... }:

# In flake-parts perSystem
{ config, pkgs, system, self, inputs, ... }:
```

### Custom Module Arguments

```nix
# flake.nix
{
  outputs = { self, nixpkgs, ... }: {
    nixosModules.my-module = { config, lib, pkgs, myCustomArg, ... }: {
      # myCustomArg available here
    };
  };
}

# When using module:
{ config, lib, pkgs, ... }:
{
  imports = [ inputs.self.nixosModules.my-module ];
  
  # Pass custom argument via specialArgs
  nixpkgs.config.specialArgs = { myCustomArg = "value"; };
}
```

### Special Args in NixOS

```nix
# flake.nix
{
  outputs = { self, nixpkgs, ... }: {
    nixosConfigurations.my-host = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [ ./configuration.nix ];
      specialArgs = {
        mySecret = "secret-value";
        deployKey = "ssh-key";
      };
    };
  };
}
```

```nix
# configuration.nix
{ config, lib, pkgs, mySecret, deployKey, ... }:
{
  # Use mySecret, deployKey in config
}
```

## Module Composition

### Merging Modules

```nix
# Multiple modules defining same option
# Last one wins (or use mkForce/mkDefault)

{ config, lib, ... }:
{
  # This module
  services.nginx.enable = true;
}

# Another module
{ config, lib, ... }:
{
  # This will override the above
  services.nginx.enable = false;
}
```

### Using `mkMerge`

```nix
{ config, lib, ... }:
{
  config = lib.mkMerge [
    { services.nginx.enable = true; }
    (lib.mkIf config.enableFeatureX { services.nginx.enable = false; })
  ];
}
```

### Conditional Modules

```nix
{ config, lib, ... }:
{
  imports = lib.mkIf config.myFeature.enable [
    ./feature-module.nix
  ];
}
```

## Module Documentation

### Generating Docs

```bash
# NixOS options
nixos-option --json services.my-module

# Home Manager options
home-manager-options --json

# From flake
nix eval .#nixosConfigurations.my-host.config.services.my-module --json
```

### Documenting Options

```nix
{ lib, ... }:
{
  options.my-module = {
    enable = lib.mkEnableOption "My Module" {
      description = ''
        This module does amazing things.
        
        ## Features
        - Feature A
        - Feature B
      '';
    };
    
    setting = lib.mkOption {
      type = lib.types.str;
      default = "default";
      description = "A setting";
      example = "custom-value";
    };
  };
}
```

## Testing Modules

### NixOS VM Tests

```nix
# tests/my-module.nix
{ pkgs, ... }:
{
  imports = [ ../configuration.nix ];
  
  # Test-specific config
  services.my-module.enable = true;
  
  # Test script
  testScript = ''
    startAll()
    machine.waitForUnit("my-service")
    machine.succeed("systemctl is-active my-service")
  '';
}
```

```bash
nix build .#nixosConfigurations.test.config.system.build.vm
./result/bin/run-*-vm
```

### Unit Tests with `nixos-option`

```bash
# Check option exists
nixos-option services.my-module.enable

# Check type
nixos-option --show-type services.my-module.setting

# Check default
nixos-option --show-default services.my-module.setting
```

## Best Practices

1. **Separate modules by concern** - packages, devShells, checks, nixos, home
2. **Use `flake-parts`** - Reduces boilerplate for multi-system
3. **Pass `specialArgs`** - For secrets, deploy keys, custom args
4. **Document options** - Use `description`, `example` in `mkOption`
5. **Test in VM** - Use `nixosSystem` with test config
6. **Use `follows`** - Share nixpkgs across all inputs
7. **Keep modules pure** - No `import <nixpkgs> {}`, use `pkgs` arg
8. **Use `lib.mkIf`/`mkMerge`** - For conditional config