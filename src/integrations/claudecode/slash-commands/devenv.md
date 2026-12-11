# /nix:devenv:up

Start devenv processes using process-compose.

## Usage

```
/nix:devenv:up <projectDir> [--detached] [--services <services>]
```

## Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectDir | string | Yes | Project directory containing devenv.yaml and devenv.nix |
| detached | boolean | No | Run in background |
| services | array | No | Specific services to start (default: all) |

## Examples

### Start all services
```
/nix:devenv:up .
```

### Start in background
```
/nix:devenv:up . --detached
```

### Start specific services
```
/nix:devenv:up . --services postgres redis
```

## Response

```json
{
  "success": true,
  "data": {
    "projectDir": ".",
    "services": ["postgres", "redis"],
    "status": "running"
  }
}
```

## See Also

- /nix:devenv:shell - Enter devenv shell
- /nix:devenv:generate - Generate devenv.yaml
- /nix:devenv:export - Export CI configuration