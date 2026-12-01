# Home Manager Modules

Home Manager module patterns and best practices.

## Basic Module Structure

```nix
{ config, lib, pkgs, ... }:

{
  home.username = "alice";
  home.homeDirectory = "/home/alice";

  home.stateVersion = "24.11";

  home.packages = with pkgs; [
    firefox
    vim
    git
  ];

  programs.bash.enable = true;
  programs.bash.shellAlias = {
    ll = "ls -l";
  };

  xdg.configFile."nvim/init.lua".source = ./dotfiles/nvim/init.lua;
}
```

## Home Manager Options

| Option | Description |
|--------|-------------|
| `home.username` | Username |
| `home.homeDirectory` | Home directory path |
| `home.stateVersion` | Home Manager version |
| `home.packages` | User packages |
| `programs.<name>.enable` | Enable a program |
| `xdg.configFile."path"` | Config file content |
| `home.sessionVariables` | Environment variables |

## Programs Configuration

```nix
programs.zsh = {
  enable = true;
  enableAutosuggestions = true;
  enableSyntaxHighlighting = true;
  ohMyZsh = {
    enable = true;
    plugins = [ "git" "docker" ];
  };
};

programs.emacs = {
  enable = true;
  package = pkgs.emacsGtkNoX11;
  defaultEditor = true;
};

programs.gnome-terminal = {
  enable = true;
  profiles.default = {
    useSystemFont = false;
    font = "Monospace 12";
    loginShell = true;
  };
};
```

## Dotfiles Management

### Using symlinks
```nix
xdg.configFile."nvim/init.lua".source = ./dotfiles/nvim/init.lua;
```

### Using home.fileMatches
```nix
home.fileMatches = [
  {
    pattern = "*";
    exclude = [ ".git" ];
    type = "symlink";
    source = ./dotfiles;
  }
];
```

### Using home.file
```nix
home.file."config.toml".text = ''
key = "value"
'';
```

## Best Practices

1. Pin `home.stateVersion` for reproducible upgrades
2. Use `source` for dotfiles, `text` for generated content
3. Organize by program in separate files
4. Use `home-manager.files` for complex setups
5. Keep secrets out of home.nix (use sops-nix)