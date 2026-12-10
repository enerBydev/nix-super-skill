# Devenv Modules Reference

Complete reference for devenv.yaml configuration.

> **devenv 2.x split:** `devenv.yaml` carries inputs, packages, imports and
> allow/impure flags. Language, service, environment, hook and script settings
> shown below belong in `devenv.nix` (for example
> `languages.python.enable = true;`, `services.postgres.enable = true;`,
> `env.FOO = "bar";`). `nix.devenv.generate` writes both files.

## Top-Level Structure

```yaml
# devenv.yaml
version: 1  # Required: config version

# Language runtimes
languages:
  python:
    version: "3.12"
    packages: [ "poetry", "pytest" ]
  nodejs:
    version: "20"
    packageManager: "pnpm"
  rust:
    version: "stable"
    components: [ "rust-analyzer", "clippy" ]
  go:
    version: "1.22"
  java:
    version: "21"
    distribution: "temurin"

# Nix packages available in environment
packages:
  - postgresql
  - redis
  - nginx
  - git
  - jq
  - ripgrep

# Process composition (services)
services:
  postgres:
    command: "postgres"
    healthcheck:
      command: "pg_isready"
      interval: 5s
      timeout: 3s
      retries: 10
  redis:
    command: "redis-server"
    healthcheck:
      command: "redis-cli ping"
      interval: 5s

# Environment variables
env:
  DATABASE_URL: "postgresql://postgres@localhost:5432/myapp"
  REDIS_URL: "redis://localhost:6379"
  API_KEY: "${SECRET_API_KEY}"  # From .env or shell

# Shell hooks
enterShell: |
  echo "Welcome to the project!"
  echo "Run 'devenv up' to start services"

# Pre-commit hooks
hooks:
  pre-commit:
    commands:
      - "cargo fmt --check"
      - "cargo clippy -- -D warnings"

# Git integration
git:
  hooks:
    pre-commit: true
    commit-msg: true

# IDE integration
vscode:
  extensions:
    - rust-lang.rust-analyzer
    - vscodevim.vim
  settings:
    editor.formatOnSave: true
```

## Language Configuration

### Python
```yaml
languages:
  python:
    version: "3.12"           # or "3.11", "3.10", "pypy3.10"
    packageManager: "poetry"  # or "pip", "uv", "pdm"
    packages:
      - "pytest"
      - "black"
      - "mypy"
    # Virtual env handled automatically
```

### Node.js
```yaml
languages:
  nodejs:
    version: "20"             # or "18", "lts"
    packageManager: "pnpm"    # or "npm", "yarn", "bun"
    # pnpm/yarn/npm lockfile detected automatically
```

### Rust
```yaml
languages:
  rust:
    version: "stable"         # or "1.75.0", "beta", "nightly"
    components:
      - "rust-analyzer"
      - "clippy"
      - "rustfmt"
      - "rust-src"
    targets:
      - "wasm32-unknown-unknown"
    # Cargo cache shared globally
```

### Go
```yaml
languages:
  go:
    version: "1.22"           # or "1.21", "1.20"
    # Go modules handled automatically
```

### Java
```yaml
languages:
  java:
    version: "21"             # or "17", "11", "8"
    distribution: "temurin"   # or "corretto", "zulu", "liberica"
    # Maven/Gradle detected automatically
```

## Packages

### From nixpkgs
```yaml
packages:
  - postgresql
  - redis
  - nginx
  - git
  - jq
  - curl
  - docker
  - kubectl
```

### With Specific Version
```yaml
packages:
  - nodejs-20
  - python311
  - golang-1_22
```

### Custom Packages
```yaml
packages:
  - my-custom-package  # From overlay or local flake
```

## Services (Process Compose)

### Basic Service
```yaml
services:
  myservice:
    command: "my-binary --port 8080"
    # Working directory defaults to project root
```

### Service with Healthcheck
```yaml
services:
  postgres:
    command: "postgres"
    healthcheck:
      command: "pg_isready -U postgres"
      interval: 5s
      timeout: 3s
      retries: 10
      start_period: 10s
```

### Service with Dependencies
```yaml
services:
  api:
    command: "uvicorn main:app --port 8000"
    depends_on:
      - postgres
      - redis
  worker:
    command: "celery -A tasks worker"
    depends_on:
      - redis
  postgres:
    command: "postgres"
  redis:
    command: "redis-server"
```

### Service with Environment
```yaml
services:
  api:
    command: "uvicorn main:app"
    env:
      DATABASE_URL: "postgresql://postgres@localhost:5432/myapp"
      REDIS_URL: "redis://localhost:6379"
    envFiles:
      - ".env.local"
```

### Service with Volumes
```yaml
services:
  postgres:
    command: "postgres"
    volumes:
      - "./data/postgres:/var/lib/postgresql/data"
  redis:
    command: "redis-server --appendonly yes"
    volumes:
      - "./data/redis:/data"
```

### Service Lifecycle
```yaml
services:
  db:
    command: "postgres"
    # Start order: healthcheck passes -> service ready
    # Stop order: reverse of start
    restart: "on-failure"  # or "always", "never"
```

## Environment Variables

### Static Values
```yaml
env:
  APP_ENV: "development"
  LOG_LEVEL: "debug"
  PORT: "8080"
```

### From .env File
```yaml
envFiles:
  - ".env"
  - ".env.local"
  - ".env.${DEPLOY_ENV}"
```

### From Shell
```yaml
env:
  # Inherited from shell
  - "HOME"
  - "USER"
  - "SSH_AUTH_SOCK"
  # Or explicit
  API_KEY: "${API_KEY}"  # From shell or .env
```

### Computed Values
```yaml
env:
  # Using shell commands
  GIT_COMMIT: "$(git rev-parse --short HEAD)"
  BUILD_DATE: "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  
  # Using devenv functions
  PROJECT_NAME: "${devenv.project.name}"
  PROJECT_ROOT: "${devenv.project.root}"
```

## Shell Hooks

### enterShell
```yaml
enterShell: |
  echo "🚀 Welcome to ${devenv.project.name}!"
  echo "Run 'make help' for available commands"
```

### leaveShell
```yaml
leaveShell: |
  echo "Goodbye!"
```

### Pre-commit Hooks
```yaml
hooks:
  pre-commit:
    commands:
      - "cargo fmt --check"
      - "cargo clippy -- -D warnings"
      - "pytest --tb=short"
  commit-msg:
    commands:
      - "commitlint"
```

## Git Integration

```yaml
git:
  hooks:
    pre-commit: true
    commit-msg: true
    pre-push: false
  # Custom hook commands
  hooksConfig:
    pre-commit:
      - "cargo fmt --check"
```

## VS Code Integration

```yaml
vscode:
  extensions:
    - rust-lang.rust-analyzer
    - vscodevim.vim
    - eamodio.gitlens
    - usernamehw.errorlens
  settings:
    editor.formatOnSave: true
    editor.codeActionsOnSave:
      source.organizeImports: explicit
    rust-analyzer.checkOnSave.command: "clippy"
```

## Advanced Configuration

### Multiple Environments
```yaml
# devenv.yaml
version: 1

# Base config
packages: [ "git", "jq" ]

# Environment-specific overrides
environments:
  dev:
    packages: [ "postgresql", "redis" ]
    services:
      postgres: { command: "postgres" }
      redis: { command: "redis-server" }
    env:
      APP_ENV: "development"
  
  test:
    packages: [ "postgresql" ]
    env:
      APP_ENV: "test"
  
  prod:
    env:
      APP_ENV: "production"
```

Usage:
```bash
devenv shell --environment dev
devenv up --environment test
```

### Extending from Another Devenv
```yaml
# devenv.yaml
version: 1
extends: "./devenv-base.yaml"  # or github:user/repo?dir=path

packages:
  - additional-package

services:
  extra-service:
    command: "extra-command"
```

### Using Nix Expressions
```yaml
packages:
  - (pkgs.python3.withPackages (ps: [ ps.requests ps.pytest ]))
  - (pkgs.nodePackages.create-react-app)
```

### Override Language Version
```yaml
languages:
  python:
    version: "3.11"  # Override from base
```

## Commands Reference

| Command | Description |
|---------|-------------|
| `devenv up` | Start all processes |
| `devenv up -d` | Start processes in background |
| `devenv up postgres` | Start specific processes |
| `devenv shell` | Enter development shell |
| `devenv shell -- cargo test` | Run command in shell |
| `devenv processes list` | Show process status |
| `devenv processes logs postgres` | Show specific process logs |
| `devenv down` | Stop all processes |
| `devenv processes stop postgres` | Stop specific process |
| `devenv processes restart` | Restart processes |
| `devenv container build myapp` | Build a container defined in `containers.myapp` |
| `devenv info` | Show resolved environment, packages, scripts and tasks |
| `devenv eval packages` | Evaluate a devenv.nix attribute as JSON |
| `devenv test` | Run the `enterTest` script |
| `devenv gc` | Garbage collect devenv store paths |

`nix.devenv.export` generates GitHub Actions or GitLab CI files locally; devenv 2.x has no
`devenv export` subcommand.

## Best Practices

1. **Pin nixpkgs in flake** - Use flake for reproducible environments
2. **Use `devenv.yaml` + flake.nix** - Devenv for services, flake for packages
3. **Keep services stateless** - Use volumes for persistence
4. **Healthchecks for dependencies** - Ensure services start in order
5. **Use `.env` for secrets** - Never commit secrets to devenv.yaml
6. **Generate CI files** - Use `nix.devenv.export` for GitHub Actions/GitLab CI
6. **Version control `devenv.lock`** - For reproducible service versions