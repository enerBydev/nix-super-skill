{ pkgs, ... }:

{
  packages = [ pkgs.git ];

  enterShell = ''
    echo "migrated shell: edit devenv.nix to restore your shell.nix dependencies"
  '';
}
