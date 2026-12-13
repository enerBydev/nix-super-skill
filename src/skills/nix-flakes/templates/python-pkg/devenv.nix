{ pkgs, ... }:

{
  languages.python.enable = true;
  # Align the interpreter with the python312 packages below (devenv defaults
  # to pkgs.python3).
  languages.python.package = pkgs.python312;
  packages = [ pkgs.python312Packages.pytest ];
}
