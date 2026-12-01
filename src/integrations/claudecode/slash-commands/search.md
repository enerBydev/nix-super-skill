# /nix:search

Search nixpkgs for packages, options, or modules.

## Usage

```
/nix:search <query> [--type <type>] [--limit <limit>]
```

## Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| query | string | Yes | Search query |
| type | string | No | Type: packages, options, modules (default: packages) |
| limit | number | No | Maximum results to return (default: 20) |

## Examples

### Search packages
```
/nix:search postgresql
```

### Search options
```
/nix:search services.postgresql --type options
```

### Limit results
```
/nix:search nginx --limit 5
```

## Response

```json
{
  "success": true,
  "data": {
    "packages": [
      {
        "name": "postgresql",
        "version": "15.0",
        "description": "PostgreSQL database"
      }
    ]
  }
}
```

## See Also

- /nix:option - Look up specific option
- /nix:doctor - Check environment health