# XDG Integration

Integrating Home Manager with XDG Base Directory Specification.

## XDG Directories

Home Manager follows the XDG Base Directory Specification:

| Variable | Default | Description |
|----------|---------|-------------|
| `XDG_CONFIG_HOME` | `$HOME/.config` | User config files |
| `XDG_DATA_HOME` | `$HOME/.local/share` | User data files |
| `XDG_CACHE_HOME` | `$HOME/.cache` | User cache files |
| `XDG_STATE_HOME` | `$HOME/.local/state` | User state files |
| `XDG_RUNTIME_DIR` | `/run/user/$UID` | Runtime files |

## Configuring XDG Directories

```nix
{ config, lib, pkgs, ... }:

{
  xdg.configFile."gtk-3.0/settings.ini".text = ''
    [Settings]
    gtk-theme-name = Adwaita
    gtk-icon-theme-name = Adwaita
  '';

  xdg.dataFile."applications/myapp.desktop".text = ''
    [Desktop Entry]
    Name=My App
    Exec=myapp
    Type=Application
  '';
}
```

## Desktop Entry Files

```nix
xdg.dataFile."applications/custom.desktop".text = ''
[Desktop Entry]
Version=1.0
Type=Application
Name=Custom App
Exec=/run/current-system/sw/bin/custom-app
Icon=custom-app
Categories=Utility;
Terminal=false
'';
```

## MIME Types

```nix
xdg.dataFile."mime/packages/custom.xml".text = ''
<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/x-custom">
    <comment>Custom file type</comment>
    <glob pattern="*.custom"/>
  </mime-type>
</mime-info>
'';
```

## Best Practices

1. Use `xdg.configFile` for configuration files
2. Use `xdg.dataFile` for data files (desktop entries, icons, etc.)
3. Follow XDG naming conventions
4. Test desktop entries with `desktop-file-validate`