# /nix:flake:init

Initialize a new flake from a template.

## Usage

```
/nix:flake:init <template> <targetDir>
```

## Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| template | string | Yes | Packaged template name (for example `rust-app`) or template flake URL (`github:user/repo#template`) |
| targetDir | string | Yes | Target directory for the new flake |
| overwrite | boolean | No | Not supported; targetDir must be empty |

## Examples

### Initialize Rust app
```
/nix:flake:init rust-app ./my-app
```

### Initialize Python package
```
/nix:flake:init python-pkg ./my-pkg
```

### Node.js app
```
/nix:flake:init nodejs-app ./my-app
```

## Response

```json
{
  "success": true,
  "data": {
    "targetDir": "./my-app",
    "template": "rust-app"
  }
}
```

## See Also

- /nix:flake:show - Show flake outputs
- /nix:flake:check - Check flake validity
- /nix:flake:update - Update flake inputs