# Write NixOS Module Prompt

Use this prompt to create well-structured NixOS modules.

## Module Template

```nix
{ config, lib, pkgs, ... }:

let
  cfg = config.services.my-service;
in
{
  # Options declaration
  options.services.my-service = {
    enable = lib.mkEnableOption "my-service";
    
    port = lib.mkOption {
      type = lib.types.port;
      default = 8080;
      description = "Port to listen on";
    };
    
    settings = lib.mkOption {
      type = lib.types.attrsOf lib.types.str;
      default = { };
      description = "Additional configuration settings";
    };
    
    extraConfig = lib.mkOption {
      type = lib.types.lines;
      default = "";
      description = "Raw configuration lines";
    };
  };

  # Configuration
  config = lib.mkIf cfg.enable {
    # Systemd service
    systemd.services.my-service = {
      description = "My Service";
      wantedBy = [ "multi-user.target" ];
      after = [ "network.target" ];
      
      serviceConfig = {
        User = "my-service";
        Group = "my-service";
        ExecStart = "${pkgs.my-service}/bin/my-service --port ${toString cfg.port}";
        Restart = "on-failure";
        Environment = lib.optionalAttrs cfg.settings (s: 
          lib.concatMapStringsSep " " (k: v: "${k}=${v}") (builtins.attrNames s)
        );
      };
    };
    
    # User/group
    users.users.my-service = {
      isSystemUser = true;
      description = "My Service User";
    };
    
    # Firewall
    networking.firewall.allowedTCPPorts = [ cfg.port ];
    
    # Config file (if needed)
    environment.etc."my-service/config.yaml".text = lib.mkIf (cfg.settings != { }) ''
      port: ${toString cfg.port}
      ${lib.concatMapStringsSep "\n" (k: v: "${k}: ${v}") (builtins.attrNames cfg.settings)}
      ${cfg.extraConfig}
    '';
  };
}
```

## Option Types Reference

| Type | Usage |
|------|-------|
| `lib.types.bool` | true/false |
| `lib.types.int` | Integer |
| `lib.types.port` | Port number (1-65535) |
| `lib.types.str` | String |
| `lib.types.lines` | Multi-line string |
| `lib.types.path` | File path |
| `lib.types.package` | Nix package |
| `lib.types.attrsOf t` | Attribute set with values of type t |
| `lib.types.listOf t` | List of type t |
| `lib.types.either t1 t2` | Either type t1 or t2 |
| `lib.types.oneOf [ "a" "b" ]` | Enum |
| `lib.types.submodule { ... }` | Nested module |
| `lib.types.nullOr t` | Null or type t |

## Common Patterns

### Enable Option
```nix
enable = lib.mkEnableOption "service description";
# Creates: enable, package, configFile (optional)
```

### With Default Package
```nix
enable = lib.mkEnableOption "my service" {
  default = false;
  package = pkgs.my-service;  # Optional
};
```

### Port with Validation
```nix
port = lib.mkOption {
  type = lib.types.port;
  default = 8080;
  description = "Listen port";
  example = 3000;
};
```

### List of Strings
```nix
extraArgs = lib.mkOption {
  type = lib.types.listOf lib.types.str;
  default = [ ];
  description = "Additional command line arguments";
};
```

### Attribute Set of Strings
```nix
envVars = lib.mkOption {
  type = lib.types.attrsOf lib.types.str;
  default = { };
  description = "Environment variables";
};
```

### Submodule (Nested Config)
```nix
database = lib.mkOption {
  type = lib.types.submodule {
    options = {
      host = lib.mkOption { type = lib.types.str; default = "localhost"; };
      port = lib.mkOption { type = lib.types.port; default = 5432; };
      name = lib.mkOption { type = lib.types.str; default = "mydb"; };
      user = lib.mkOption { type = lib.types.str; default = "myuser"; };
      passwordFile = lib.mkOption { type = lib.types.path; };
    };
  };
  default = { };
  description = "Database configuration";
};
```

### Conditional Config with `mkIf`/`mkMerge`
```nix
config = lib.mkIf cfg.enable {
  # Only applied when enabled
  systemd.services.my-service = { ... };
};

# Multiple conditions
config = lib.mkMerge [
  (lib.mkIf cfg.enable { ... })
  (lib.mkIf cfg.enable && cfg.featureX { ... })
];
```

### Force/Override Precedence
```nix
# In module:
config = {
  services.nginx.enable = lib.mkForce true;  # Cannot be overridden
  services.nginx.enable = lib.mkDefault true; # Can be overridden
};
```

## Systemd Service Best Practices

### Basic Service
```nix
systemd.services.my-service = {
  description = "My Service";
  wantedBy = [ "multi-user.target" ];
  after = [ "network.target" ];
  serviceConfig = {
    Type = "simple";
    User = "my-service";
    ExecStart = "${pkgs.my-service}/bin/my-service";
    Restart = "on-failure";
    RestartSec = 5;
    # Resource limits
    LimitNOFILE = 65536;
    MemoryMax = "512M";
    CPUQuota = "200%";
  };
};
```

### Socket Activation
```nix
systemd.services.my-service = {
  description = "My Service";
  wantedBy = [ "sockets.target" ];
  serviceConfig = {
    Type = "notify";
    ExecStart = "${pkgs.my-service}/bin/my-service";
  };
};

systemd.sockets.my-service = {
  wantedBy = [ "sockets.target" ];
  socketConfig = {
    ListenStream = 8080;
    Accept = true;
  };
};
```

### Timer (Periodic)
```nix
systemd.timers.my-service = {
  wantedBy = [ "timers.target" ];
  timerConfig = {
    OnCalendar = "daily";
    Persistent = true;
    RandomizedDelaySec = "1h";
  };
};
```

## Config File Generation

### Simple Text
```nix
environment.etc."my-service/config".text = ''
  port = ${toString cfg.port}
  debug = ${lib.if cfg.debug "true" "false"}
'';
```

### From Attribute Set
```nix
environment.etc."my-service/config.yaml".text = lib.generators.toYAML cfg.settings;
```

### Using `lib.concatMapStringsSep`
```nix
environment.etc."my-service/config".text = ''
  ${lib.concatMapStringsSep "\n" (k: v: "${k}=${v}") (builtins.attrNames cfg.settings)}
'';
```

### Template with `pkgs.writeText`
```nix
environment.etc."my-service/config" = pkgs.writeText "config" ''
  # Generated by NixOS module
  port = ${toString cfg.port}
  ${cfg.extraConfig}
'';
```

## Testing Modules

### In NixOS Test VM
```nix
# test.nix
{ pkgs, ... }:
{
  imports = [ ./my-module.nix ];
  services.my-service.enable = true;
  services.my-service.port = 8080;
}
```

```bash
nix build .#nixosConfigurations.test.config.system.build.vm
./result/bin/run-*-vm
```

### Unit Test with `nixos-option`
```bash
nixos-option --json services.my-service
```

### Check Module Loads
```bash
nix eval --raw -f '<nixpkgs/nixos>' 'config.services.my-service.enable'
```

## Documentation

Add to `options.services.my-service.enable`:
```nix
enable = lib.mkEnableOption "My Service" {
  description = ''
    My Service is a fantastic service that does amazing things.
    
    It supports:
    - Feature A
    - Feature B
    - Feature C
    
    See https://example.com for more info.
  '';
};
```

## Checklist

- [ ] Uses `lib.mkEnableOption` for enable
- [ ] All options have `type`, `default`, `description`, `example`
- [ ] Uses `lib.mkIf cfg.enable` for conditional config
- [ ] Systemd service has proper `after`, `wantedBy`
- [ ] Systemd service has `User`/`Group` if not root
- [ ] Firewall ports opened if needed
- [ ] Config files generated declaratively
- [ ] No `import <nixpkgs> {}`
- [ ] Uses `pkgs` from arguments
- [ ] Tested with `nixos-option` and VM test