# Devenv Integrations

Integrating devenv with IDEs, CI/CD, direnv, and other tools.

## Direnv Integration

### Automatic Shell Loading

```bash
# .envrc
use devenv
```

```bash
# Allow direnv
direnv allow
```

Now `cd` into project automatically loads devenv shell.

### Advanced direnv Config

```bash
# .envrc
use devenv

# Additional env vars
export PYTHONPATH="${PWD}/src:${PYTHONPATH}"

# Watch for changes
watch_file devenv.yaml
watch_file flake.nix
watch_file .env.local
```

### Direnv + Devenv Features

```bash
# Auto-start services on shell enter
export DEVENV_AUTO_START=1

# Or use hook
# .envrc
use devenv
if [ -n "$DEVENV_AUTO_START" ]; then
  devenv up -d
fi
```

## VS Code Integration

### Automatic Extension Installation

```yaml
# devenv.yaml
vscode:
  extensions:
    - rust-lang.rust-analyzer
    - vscodevim.vim
    - eamodio.gitlens
    - usernamehw.errorlens
    - tamasfe.even-better-toml
    - bierner.markdown-mermaid
  settings:
    editor.formatOnSave: true
    editor.codeActionsOnSave:
      source.organizeImports: explicit
    rust-analyzer.checkOnSave.command: "clippy"
    python.defaultInterpreterPath: "${devenv.project.root}/.venv/bin/python"
```

### Tasks Configuration

```json
// .vscode/tasks.json (auto-generated or manual)
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "devenv: up",
      "type": "shell",
      "command": "devenv",
      "args": ["up", "-d"],
      "group": "build",
      "presentation": {
        "reveal": "always"
      }
    },
    {
      "label": "devenv: shell",
      "type": "shell",
      "command": "devenv",
      "args": ["shell"],
      "group": "test"
    },
    {
      "label": "devenv: test",
      "type": "shell",
      "command": "devenv",
      "args": ["shell", "--command", "cargo test"],
      "group": "test"
    }
  ]
}
```

### Launch Configuration

```json
// .vscode/launch.json
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Debug API (devenv)",
      "type": "lldb",
      "request": "launch",
      "program": "${workspaceFolder}/target/debug/my-api",
      "args": [],
      "cwd": "${workspaceFolder}",
      "env": {
        "DATABASE_URL": "postgresql://postgres@localhost:5432/myapp",
        "RUST_BACKTRACE": "1"
      },
      "preLaunchTask": "devenv: up"
    }
  ]
}
```

## CI/CD Integration

### GitHub Actions

```yaml
# .github/workflows/ci.yml
name: CI
on: [push, pull_request]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: cachix/install-nix-action@v31
      - name: Install devenv
        run: nix profile install nixpkgs#devenv
      - name: Run tests
        run: devenv test
```

### Generating CI with `nix.devenv.export`

`nix.devenv.export` writes a CI workflow locally, without invoking devenv:

```json
{ "projectDir": ".", "format": "github-actions", "output": ".github/workflows/devenv.yml" }
```

Supported formats are `github-actions` (default) and `gitlab-ci`. Devenv 2.x removed the
`devenv export` subcommand, and there is no Docker Compose export: the tool rejects
`docker-compose` with an explicit error.

### GitLab CI

```yaml
# .gitlab-ci.yml
devenv-test:
  image: nixos/nix:latest
  script:
    - nix --extra-experimental-features 'nix-command flakes' profile install nixpkgs#devenv
    - devenv test
```

### Custom CI with Devenv Shell

```yaml
# .github/workflows/ci.yml
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: cachix/install-nix-action@v31
      - name: Run tests
        run: |
          nix run github:cachix/devenv -- shell -- cargo test
```

## Container Integration

Devenv 2.x has no Docker Compose export. Define containers in `devenv.nix` and build them
with devenv instead:

```nix
# devenv.nix
containers.myapp = {
  name = "myapp";
  startupCommand = "myapp";
};
```

```bash
devenv container build myapp
devenv container run myapp
```

### Dockerfile for Devenv

```dockerfile
# Dockerfile
FROM nixos/nix:latest

# Install devenv
RUN nix profile install nixpkgs#devenv

WORKDIR /app
COPY . .

# Enter devenv shell
CMD ["devenv", "shell"]
```

### Multi-stage Build

```dockerfile
# Build stage
FROM nixos/nix:latest AS builder
WORKDIR /app
COPY . .
RUN nix build .#my-app

# Runtime stage
FROM gcr.io/distroless/cc-debian12
COPY --from=builder /nix/store/xxx-my-app /app
CMD ["/app/bin/my-app"]
```

## Git Hooks

### Pre-commit

```yaml
# devenv.yaml
hooks:
  pre-commit:
    commands:
      - "cargo fmt --check"
      - "cargo clippy -- -D warnings"
      - "cargo test --lib"
```

### Using pre-commit Framework

```yaml
# .pre-commit-config.yaml
repos:
  - repo: local
    hooks:
      - id: devenv-fmt
        name: devenv fmt
        entry: devenv shell --command "cargo fmt --check"
        language: system
        pass_filenames: false
      
      - id: devenv-clippy
        name: devenv clippy
        entry: devenv shell --command "cargo clippy -- -D warnings"
        language: system
        pass_filenames: false
```

```bash
# Install
pre-commit install
```

## Tmux Integration

### Tmuxinator Config

```yaml
# .tmuxinator.yml
name: myproject
root: ~/projects/myproject

pre_window: devenv shell

windows:
  - editor:
      layout: main-vertical
      panes:
        - nvim
        - # empty for shell
  - services:
      layout: tiled
      panes:
        - devenv up
        - devenv processes logs -f
  - test:
      panes:
        - devenv shell --command "cargo test --workspace"
        - devenv shell --command "cargo watch -x test"
```

## Editor Integration

### Neovim (with LSP)

```lua
-- init.lua or lsp config
require'lspconfig'.rust_analyzer.setup{
  cmd = { "devenv", "shell", "--command", "rust-analyzer" },
  -- Or use nix run
  -- cmd = { "nix", "run", "nixpkgs#rust-analyzer" },
}

-- Or use nvim-lspconfig with nix
require'lspconfig'.nil_ls.setup{}  -- Nix language server
```

### Helix Editor

```toml
# ~/.config/helix/languages.toml
[[language]]
name = "rust"
language-servers = ["rust-analyzer"]
command = "devenv shell --command rust-analyzer"
```

### Emacs (lsp-mode)

```elisp
;; init.el
(lsp-register-custom-settings
 '(("devenv-rust-analyzer" :type string :default "devenv shell --command rust-analyzer")))

(lsp-setup rust-analyzer
  :cmd ("devenv" "shell" "--command" "rust-analyzer"))
```

## Shell Integration

### Fish Shell

```fish
# config.fish
# Auto-load devenv with direnv
direnv hook fish | source

# Or manual function
function devenv_shell
  devenv shell $argv
end
```

### Zsh

```zsh
# .zshrc
# Direnv hook
eval "$(direnv hook zsh)"

# Devenv aliases
alias dv="devenv"
alias dvu="devenv up -d"
alias dvs="devenv shell"
alias dvl="devenv processes logs -f"
```

### Bash

```bash
# .bashrc
eval "$(direnv hook bash)"

alias dv="devenv"
alias dvu="devenv up -d"
alias dvs="devenv shell"
```

## Language Server Protocol (LSP)

### Rust Analyzer via Devenv

```json
// .vscode/settings.json
{
  "rust-analyzer.linkedProjects": ["${workspaceFolder}/Cargo.toml"],
  "rust-analyzer.rustc.source": "discover",
  "rust-analyzer.cargo.targetDir": "${workspaceFolder}/target",
  "rust-analyzer.checkOnSave.command": "clippy"
}
```

### Python (pyright/pylsp)

```yaml
# devenv.yaml
languages:
  python:
    version: "3.12"
    packages:
      - "pyright"
      - "python-lsp-server"
      - "python-lsp-black"
      - "python-lsp-ruff"
```

```json
// .vscode/settings.json
{
  "python.defaultInterpreterPath": "${workspaceFolder}/.venv/bin/python",
  "python.linting.enabled": true,
  "python.linting.ruffEnabled": true
}
```

## Monitoring and Observability

### Prometheus Metrics

```yaml
# devenv.yaml
services:
  api:
    command: "my-api --metrics-port 9090"
    env:
      PROMETHEUS_PORT: "9090"
  
  prometheus:
    command: "prometheus --config.file=prometheus.yml"
    volumes:
      - "./prometheus.yml:/etc/prometheus/prometheus.yml"
```

### Grafana Dashboards

Service definitions live in `devenv.nix`; inspect them with `devenv info` or `devenv eval`.

## Best Practices

1. **Use direnv for seamless shell integration** - Automatic env loading
2. **Generate CI locally** - `nix.devenv.export` with `github-actions` or `gitlab-ci`
3. **Commit `.env` but not `.env.local`** - Defaults vs secrets
4. **Use VS Code tasks for common commands** - Consistent team workflow
4. **Configure LSP via devenv** - Ensures correct toolchain
5. **Use `devenv up` for production-like services** - process-compose manages the configured processes
6. **Integrate with pre-commit** - Quality gates before commit
7. **Document required tools in README** - Onboarding for new team members