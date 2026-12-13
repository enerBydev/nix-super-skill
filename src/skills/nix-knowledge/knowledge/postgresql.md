# PostgreSQL on NixOS

PostgreSQL is available from nixpkgs as the `postgresql` package (with versioned
attributes such as `postgresql_16` and `postgresql_17`). The NixOS module manages
the server, its data directory, and its systemd unit declaratively.

## Enable the service

```nix
{
  services.postgresql = {
    enable = true;
    package = pkgs.postgresql_16;
  };
}
```

The cluster lives under `/var/lib/postgresql/<major version>` by default and is
created on first start. `services.postgresql.package` selects both the server and
the client tools; changing the major version does not migrate the data
directory automatically (use `pg_upgrade` or dump and restore).

## Databases, users, and first-start setup

```nix
{
  services.postgresql.ensureDatabases = [ "app" ];
  services.postgresql.ensureUsers = [
    { name = "app"; ensureDBOwnership = true; }
  ];
}
```

`ensureDatabases` and `ensureUsers` are idempotent: they are applied on every
activation, not only the first one. For one-time SQL, `initialScript` runs against
the cluster the first time it is initialized:

```nix
{
  services.postgresql.initialScript = pkgs.writeText "init.sql" ''
    CREATE ROLE app LOGIN;
    CREATE DATABASE app OWNER app;
  '';
}
```

## Configuration and authentication

```nix
{
  services.postgresql = {
    port = 5432;
    settings = {
      listen_addresses = "127.0.0.1";
      shared_buffers = "256MB";
    };
    authentication = ''
      local all all peer
      host  all all 127.0.0.1/32 scram-sha-256
    '';
  };
}
```

`settings` is written to `postgresql.conf`; `authentication` is written to
`pg_hba.conf`. By default the server listens only on local Unix sockets, so set
`listen_addresses` explicitly before connecting over TCP.

## Client tools and backups

- `pkgs.postgresql` provides `psql`, `createdb`, `pg_dump`, and `pg_restore`.
  Run `sudo -u postgres psql` to connect as the superuser over the local socket.
- `services.postgresqlBackup.enable = true;` schedules `pg_dump` backups of every
  database (or `services.postgresqlBackup.databases`) into
  `/var/backup/postgresql`.

## Development environments

devenv has its own PostgreSQL module in `devenv.nix`, separate from the NixOS
module:

```nix
{
  services.postgres.enable = true;
}
```

`devenv up` starts the database and `devenv shell` puts `psql` on `PATH`. The
NixOS module above manages a system service instead.
