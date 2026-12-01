# /nix:build

Build a Nix derivation and return the store path.

## Usage

```
/nix:build <path> [--outputs <outputs>] [--print-out-paths]
```

## Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| path | string | Yes | Path to flake, directory, or .nix file to build |
| outputs | array | No | Specific outputs to build |
| noLink | boolean | No | Don't create symlink to result |
| printOutPaths | boolean | No | Print output paths |

## Examples

### Build current flake
```
/nix:build .
```

### Build specific package
```
/nix:build ./packages/my-app
```

### Build with specific outputs
```
/nix:build . --outputs out doc
```

## Response

```json
{
  "success": true,
  "data": {
    "path": "/nix/store/xxx-my-app",
    "outputs": ["out"]
  }
}
```

## See Also

- /nix:eval - Evaluate Nix expression
- /nix:run - Run Nix package
- /nix:flake:check - Check flake validity