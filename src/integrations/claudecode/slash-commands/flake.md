# /nix:flake:init

Initialize a new flake from a template.

## Usage

```
/nix:flake:init <template> <targetDir> [--overwrite]
```

## Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| template | string | Yes | Template flake URL (github:user/repo#template) |
| targetDir | string | Yes | Target directory for the new flake |
| overwrite | boolean | No | Overwrite existing files |

## Examples

### Initialize Rust app
```
/nix:flake:init github:nix-super-skill/templates#rust-app ./my-app
```

### Initialize Python package
```
/nix:flake:init github:nix-super-skill/templates#python-pkg ./my-pkg
```

### Overwrite existing
```
/nix:flake:init github:nix-super-skill/templates#nodejs-app ./my-app --overwrite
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