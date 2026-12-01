{ pkgs, ... }:

{
  programs.cargo.enable = true;
  programs.rust-analyzer.enable = true;

  packages = [ pkgs.cargo pkgs.rustc pkgs.rust-analyzer ];

  services.postgres.enable = true;
  services.redis.enable = true;

  env = {
    DATABASE_URL = "postgresql://postgres@localhost:5432/app";
    REDIS_URL = "redis://localhost:6379";
    CARGO_NET_GIT_FETCH_WITH_CLI = "true";
  };
}