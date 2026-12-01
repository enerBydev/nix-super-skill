# Home Manager: Standalone vs NixOS Module

Comparing Home Manager standalone mode vs NixOS module integration.

## Standalone Mode

Home Manager runs independently of NixOS:

```bash
# Install home-manager
nix-channel --add https://github.com/nix-community/home-manager/archive/master.tar.gz home-manager
nix-channel --update

# Create home.nix
cat > ~/.config/nixpkgs/home.nix << 'EOF'
{ config, pkgs, ... }:
{
  home.username = "alice";
  home.packages = [ pkgs.firefox ];
}
EOF

# Apply
home-manager switch
```

**Pros:**
- Works on any distro (Ubuntu, Arch, macOS with nix-darwin)
- No NixOS required
- User-level configuration only
- Easier to try out

**Cons:**
- Limited system integration
- No systemd service management
- Separate from system configuration
- Channel management required

## NixOS Module Mode

Home Manager integrated into NixOS:

```nix
# configuration.nix
{ config, lib, pkgs, ... }:

{
  imports = [ <nixpkgs/nixos/modules/programs/home-manager.nix> ];

  home-manager.users.alice = import ./home.nix;

  programs.home-manager.enable = true;
}
```

```nix
# home.nix
{ config, lib, pkgs, ... }:

{
  home.username = "alice";
  home.homeDirectory = "/home/alice";
  home.stateVersion = "24.11";

  home.packages = with pkgs; [ firefox git ];
}
```

**Pros:**
- Integrated with system configuration
- Single source of truth
- Systemd service management
- NixOS rollbacks include home config
- Channel managed by NixOS

**Cons:**
- Requires NixOS
- Tighter coupling

## Comparison

| Feature | Standalone | NixOS Module |
|---------|-----------|--------------|
| OS requirement | Any | NixOS only |
| System integration | Limited | Full |
| Rollback support | No | Yes |
| Systemd services | No | Yes |
| Configuration file | ~/.config/nixpkgs/home.nix | Part of configuration.nix |
| Channel | Separate | NixOS channel |

## Recommendation

- **Use standalone** if you're not on NixOS or want to try Home Manager
- **Use NixOS module** if you're already on NixOS for better integration
- **Can migrate** from standalone to NixOS module later