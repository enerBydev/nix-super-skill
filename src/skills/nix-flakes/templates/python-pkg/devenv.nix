{ pkgs, ... }:

{
  languages.python.enable = true;
  packages = [ pkgs.python312Packages.pytest ];
}
