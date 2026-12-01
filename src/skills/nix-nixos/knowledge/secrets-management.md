# NixOS Secrets Management

Securely managing secrets in NixOS configurations.

## sops-nix (Recommended)

```nix
{ config, lib, pkgs, ... }:

{
  age.age.secrets."my-db-password".text = "supersecret";
  age.age.secrets."my-api-key".file = ./secrets/api-key.txt;

  sops-nix.defaults.age = true;
  sops-nix.secrets."production/database-password" = {
    owner = "root";
    group = "root";
    mode = "0400";
  };
}
```

## age Encryption

```bash
# Generate age key
age-keygen -o keys.txt

# Encrypt a secret
age -r age1... secret.txt > secret.txt.age

# Decrypt
age -d -i keys.txt secret.txt.age
```

## Home Manager Secrets

```nix
{ config, lib, pkgs, ... }:

{
  home.sessionVariables = {
    DATABASE_URL = "postgresql://user:pass@localhost/db";
  };

  # Or use sops-nix for home
  home-manager.users.youruser = import ./home.nix;
}
```

## Best Practices

1. Never commit secrets to git
2. Use sops-nix for encrypted secrets
3. Use age for encryption
4. Set proper file permissions (0400, 0600)
5. Use separate secrets per environment
6. Rotate secrets regularly