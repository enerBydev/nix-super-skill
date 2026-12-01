# NixOS Module Patterns

Common patterns for writing NixOS modules.

## Basic Module Structure

```nix
{ config, lib, pkgs, ... }:

{
  options.my-service = {
    enable = lib.mkEnableOption "my-service";
    port = lib.mkOption {
      type = lib.types.port;
      default = 8080;
      description = "Port to listen on";
    };
  };

  config = lib.mkIf config.my-service.enable {
    systemd.services.my-service = {
      description = "My Service";
      wantedBy = [ "multi-user.target" ];
      after = [ "network.target" ];
      serviceConfig = {
        ExecStart = "${pkgs.my-service}/bin/my-service --port ${toString config.my-service.port}";
      };
    };
  };
}
```

## Option Types

| Type | Description |
|------|-------------|
| `lib.mkEnableOption` | Creates enable + package + configFile options |
| `lib.types.port` | Validated port number (1-65535) |
| `lib.types.package` | Nix package reference |
| `lib.types.str` | String |
| `lib.types.int` | Integer |
| `lib.types.bool` | Boolean |
| `lib.types.listOf t` | List of type t |
| `lib.types.attrsOf t` | Attribute set with values of type t |
| `lib.types.oneOf [ ... ]` | Enum |
| `lib.types.submodule { ... }` | Nested module |
| `lib.types.nullOr t` | Null or type t |

## Config Patterns

### Conditional with mkIf
```nix
config = lib.mkIf config.my-service.enable {
  services.my-service.enable = true;
};
```

### Merge with mkMerge
```nix
config = lib.mkMerge [
  { services.my-service.enable = true; }
  (lib.mkIf config.extraFeature { services.my-service.extra = true; })
];
```

### Force/Default
```nix
config = {
  services.my-service.enable = lib.mkForce true;  # Cannot be overridden
  services.my-service.port = lib.mkDefault 8080;   # Can be overridden
};
```

## Best Practices

1. Use `lib.mkEnableOption` for boolean enable options
2. All options need `type`, `default`, `description`, `example`
3. Use `lib.mkIf cfg.enable` for conditional config
4. Systemd services need `after`, `wantedBy`
5. Use `pkgs` from arguments, not `import <nixpkgs>`
6. Document options with meaningful descriptions