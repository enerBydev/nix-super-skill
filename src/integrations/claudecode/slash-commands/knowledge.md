# /nix:knowledge:query

Semantic search over Nix knowledge graph (docs, wiki, nixpkgs, examples).

## Usage

```
/nix:knowledge:query <question> [--type <type>] [--limit <limit>]
```

## Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| question | string | Yes | Natural language question about Nix/NixOS/devenv |
| type | string | No | Filter by knowledge type: option, package, module, example, pattern |
| limit | number | No | Maximum results (default: 10) |

## Examples

### Query for PostgreSQL configuration
```
/nix:knowledge:query "How to configure PostgreSQL in NixOS?"
```

### Query with type filter
```
/nix:knowledge:query "devenv services" --type pattern
```

### Limit results
```
/nix:knowledge:query "rust flake" --limit 5
```

## Response

```json
{
  "success": true,
  "data": {
    "results": [
      {
        "id": "opt-postgresql",
        "type": "option",
        "title": "services.postgresql.enable",
        "content": "Enable PostgreSQL database service",
        "source": "nixos-options",
        "score": 0.95
      }
    ],
    "query": "How to configure PostgreSQL?",
    "tookMs": 150
  }
}
```

## See Also

- /nix:knowledge:graph - Traverse knowledge graph
- /nix:knowledge:example - Find GitHub examples