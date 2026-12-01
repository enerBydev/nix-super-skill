# Flake Inputs Patterns

Common patterns for managing flake inputs.

## Basic Patterns

### Standard nixpkgs
```nix
inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
```

### Unstable with Pinning
```nix
inputs.nixpkgs = {
  url = "github:NixOS/nixpkgs/nixos-unstable";
  # Pin to specific commit for reproducibility
  # rev = "abc123...";  # Updated periodically
};
```

### Multiple nixpkgs Versions
```nix
inputs.nixpkgs-stable.url = "github:NixOS/nixpkgs/nixos-24.11";
inputs.nixpkgs-unstable.url = "github:NixOS/nixpkgs/nixos-unstable";

# Use in outputs:
outputs = { self, nixpkgs-stable, nixpkgs-unstable, ... }: {
  packages."x86_64-linux".stable-pkg = nixpkgs-stable.legacyPackages.x86_64-linux.my-pkg;
  packages."x86_64-linux".unstable-pkg = nixpkgs-unstable.legacyPackages.x86_64-linux.my-pkg;
};
```

## Sharing Inputs (`follows`)

### Share nixpkgs with utils
```nix
inputs = {
  nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
  utils.url = "github:numtide/flake-utils";
  utils.inputs.nixpkgs.follows = "nixpkgs";  # Use same nixpkgs
};
```

### Share Multiple Inputs
```nix
inputs = {
  nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
  flake-parts.url = "github:hercules-ci/flake-parts";
  flake-utils.url = "github:numtide/flake-utils";
  devenv.url = "github:cachix/devenv";
  
  # All follow root nixpkgs
  flake-parts.inputs.nixpkgs.follows = "nixpkgs";
  flake-utils.inputs.nixpkgs.follows = "nixpkgs";
  devenv.inputs.nixpkgs.follows = "nixpkgs";
  devenv.inputs.flake-utils.follows = "flake-utils";
};
```

### Transitive Follows
```nix
inputs = {
  nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
  my-framework.url = "github:myorg/framework";
  
  # my-framework uses flake-parts internally
  my-framework.inputs.flake-parts.inputs.nixpkgs.follows = "nixpkgs";
  my-framework.inputs.nixpkgs.follows = "nixpkgs";
};
```

## Private Repositories

### GitHub with Token
```nix
inputs.private-repo = {
  url = "github:myorg/private-repo";
  # Token via environment variable or git config
  # GITHUB_TOKEN=ghp_xxx nix flake update
};
```

### Git with SSH
```nix
inputs.private-repo = {
  url = "git+ssh://git@github.com/myorg/private-repo.git?ref=main";
  # Requires SSH key in agent
};
```

### Git with HTTPS Token
```nix
inputs.private-repo = {
  url = "git+https://oauth2:TOKEN@github.com/myorg/private-repo.git?ref=main";
  # Or use .netrc / git credentials
};
```

## Local Development

### Local Path Input
```nix
inputs.my-local-lib = {
  url = "path:/home/user/projects/my-lib";
  flake = true;  # It's a flake
};
```

### Local Path (Non-Flake)
```nix
inputs.my-local-pkg = {
  url = "path:/home/user/projects/my-pkg";
  flake = false;  # Regular nix expression
  # Use as: inputs.my-local-pkg.defaultPackage.x86_64-linux
};
```

### Relative Path (in same repo)
```nix
inputs.subproject = {
  url = "git+file://${toString ./subproject}";
  flake = true;
};
```

## Input Overrides

### Override Input's Input
```nix
inputs = {
  nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
  some-tool.url = "github:someorg/tool";
  # Force some-tool to use our nixpkgs
  some-tool.inputs.nixpkgs.follows = "nixpkgs";
};
```

### Override Input URL
```nix
inputs = {
  nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
  forked-tool.url = "github:myfork/tool";
  # forked-tool's nixpkgs input will use our nixpkgs via follows
  forked-tool.inputs.nixpkgs.follows = "nixpkgs";
};
```

### Conditional Inputs
```nix
inputs = {
  nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
  
  # Optional: only include if exists
  local-overlay = if builtins.pathExists ./local-overlay then
    { url = "path:./local-overlay"; flake = true; }
  else
    { url = "github:empty/empty"; flake = false; };  # Dummy
};
```

## Monorepo Patterns

### Multiple Packages in One Flake
```nix
# flake.nix at repo root
{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
  
  outputs = { self, nixpkgs, ... }: {
    packages."x86_64-linux".pkg-a = nixpkgs.callPackage ./pkgs/pkg-a { };
    packages."x86_64-linux".pkg-b = nixpkgs.callPackage ./pkgs/pkg-b { };
    packages."x86_64-linux".pkg-c = nixpkgs.callPackage ./pkgs/pkg-c { };
    
    # Shared dev shell
    devShells."x86_64-linux".default = nixpkgs.mkShell {
      buildInputs = [ self.packages.x86_64-linux.pkg-a self.packages.x86_64-linux.pkg-b ];
    };
  };
}
```

### Sub-Flakes
```nix
# Each subproject has its own flake.nix
# Root flake aggregates
inputs.pkg-a.url = "path:./pkgs/pkg-a";
inputs.pkg-b.url = "path:./pkgs/pkg-b";

outputs = { self, pkg-a, pkg-b, ... }: {
  packages."x86_64-linux".all = [ pkg-a.packages.x86_64-linux.default pkg-b.packages.x86_64-linux.default ];
};
```

## Version Management

### Using `rev` for Pinning
```nix
inputs.nixpkgs = {
  url = "github:NixOS/nixpkgs/nixos-24.11";
  rev = "abc123def456...";  # Exact commit
};
```

### Using `revCount` (GitHub only)
```nix
inputs.nixpkgs = {
  url = "github:NixOS/nixpkgs/nixos-24.11";
  revCount = 12345;  # Nth commit from branch start
};
```

### Automatic Updates with Bot
```nix
# In flake.nix - no special config needed
# Use dependabot/renovate to update rev/revCount
```

## Special Input Types

### Tarball (for non-git sources)
```nix
inputs.source-code = {
  url = "tarball+https://example.com/source-v1.0.tar.gz";
  sha256 = "sha256-...";  # Required for tarball
  flake = false;
};
```

### Directory (for vendored deps)
```nix
inputs.vendored = {
  url = "path:./vendor/some-lib";
  flake = false;
};
```

### Mercurial
```nix
inputs.hg-repo = {
  url = "hg+https://hg.example.com/repo?rev=tip";
};
```

## Debugging Inputs

### Show Resolved Inputs
```bash
nix flake metadata --json
nix flake show --json
```

### Check Input Sources
```bash
nix path-info -r .#packages.x86_64-linux.my-pkg
```

### Update Specific Input
```bash
nix flake update nixpkgs
nix flake update utils
nix flake lock --update-input nixpkgs
```

### Inspect Lock File
```bash
cat flake.lock | jq '.nodes.nixpkgs.locked'
```

## Common Issues

### "Input 'xyz' not found"
- Check spelling in `inputs` and `outputs`
- Ensure `follows` references correct input name

### "Cyclic dependency"
- Check `follows` chains
- Avoid: A follows B, B follows A

### "Flake requires experimental features"
- Enable: `nixConfig.experimental-features = "flakes nix-command";`
- Or run with: `nix --experimental-features "flakes nix-command" flake show`

### "Cannot fetch private repo"
- Verify token/SSH key
- Check `GITHUB_TOKEN` env var
- Ensure token has `repo` scope

### "Hash mismatch"
- Update lock: `nix flake update`
- For tarball: verify `sha256` matches download