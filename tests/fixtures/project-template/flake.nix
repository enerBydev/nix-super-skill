{
  description = "Local project template for pipeline tests";

  outputs = { self }: {
    templates.default = {
      path = ./.;
      description = "Local project template for pipeline tests";
    };

    packages.x86_64-linux.default = derivation {
      name = "new-project";
      system = "x86_64-linux";
      builder = "/bin/sh";
      args = [ "-c" "echo generated > $out" ];
    };
  };
}
