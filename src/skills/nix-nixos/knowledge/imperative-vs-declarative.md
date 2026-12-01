# Imperative vs Declarative NixOS

Understanding the difference and when to use each approach.

## Declarative (Recommended)

```nix
{ config, lib, pkgs, ... }:

{
  services.nginx.enable = true;
  services.nginx.recommendedGzipSettings = true;
  services.nginx.recommendedOptimisation = true;
  services.nginx.virtualHosts."example.com" = {
    forceSSL = true;
    enableACME = true;
    locations."/" = {
      proxyPass = "http://127.0.0.1:3000";
    };
  };
}
```

**Benefits:**
- Reproducible across machines
- Version controllable
- Easy to review changes
- Atomic upgrades/rollbacks
- Self-documenting

## Imperative (Avoid)

```bash
# Don't do this
nixos-rebuild switch --option some-option value
nix-env -iA nixpkgs.some-package
systemctl enable some-service
```

**Problems:**
- Not reproducible
- Hard to track changes
- Configuration drift
- Difficult to rollback
- Not self-documenting

## When Imperative is OK

- One-time setup commands
- Debugging and testing
- Temporary workarounds
- Bootstrapping initial configuration

## Migration Path

1. Document imperative commands used
2. Convert to declarative NixOS options
3. Remove imperative scripts
4. Test on clean VM
5. Deploy to production