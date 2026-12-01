# NixOS Migration Guides

Guides for migrating from other systems to NixOS.

## From Ubuntu/Debian

### Package Migration
```bash
# List installed packages on Ubuntu
dpkg --get-selections | grep -v deinstall > ubuntu-packages.txt

# Map to NixOS equivalents (manual mapping required)
# Example:
# ubuntu: nginx  -> nixos: services.nginx.enable
# ubuntu: postgresql  -> nixos: services.postgresql.enable
```

### Service Migration
1. Export service configs from Ubuntu
2. Convert to NixOS modules
3. Test in VM
4. Deploy

## From Arch Linux

### Package Migration
```bash
# List installed packages
pacman -Qqe > arch-packages.txt

# Map to nixpkgs equivalents
```

## From macOS

### Home Manager Migration
1. Export dotfiles
2. Convert to Home Manager modules
3. Install nix-darwin or NixOS
4. Apply configuration

## General Migration Steps

1. **Inventory** - List all packages, services, configs
2. **Map** - Find NixOS equivalents
3. **Prototype** - Create test configuration
4. **Test** - Deploy to VM
5. **Migrate** - Deploy to production
6. **Cleanup** - Remove old system

## Common Mappings

| Traditional | NixOS |
|-------------|-------|
| apt install | services.X.enable + environment.systemPackages |
| systemctl enable | services.X.enable (in configuration.nix) |
| /etc/nginx/nginx.conf | services.nginx.virtualHosts (declarative) |
| crontab | systemd timers |
| /etc/fstab | fileSystems |