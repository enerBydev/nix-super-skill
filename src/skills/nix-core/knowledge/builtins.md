# Nix Builtins Reference

Complete reference for `builtins` functions available in the Nix language.

## Type Inspection
| Function | Description |
|----------|-------------|
| `builtins.typeOf x` | Returns type as string: "int", "float", "bool", "string", "path", "null", "list", "set", "lambda" |
| `builtins.isAttrs x` | True if x is an attribute set |
| `builtins.isList x` | True if x is a list |
| `builtins.isFunction x` | True if x is a function |
| `builtins.isString x` | True if x is a string |
| `builtins.isInt x` | True if x is an integer |
| `builtins.isFloat x` | True if x is a float |
| `builtins.isBool x` | True if x is a boolean |
| `builtins.isNull x` | True if x is null |

## List Operations
| Function | Description |
|----------|-------------|
| `builtins.length list` | Number of elements |
| `builtins.head list` | First element (aborts if empty) |
| `builtins.tail list` | All elements except first (aborts if empty) |
| `builtins.elemAt list idx` | Element at index (0-based, aborts if out of bounds) |
| `builtins.concatLists lists` | Concatenate multiple lists |
| `builtins.map f list` | Apply f to each element |
| `builtins.filter f list` | Keep elements where f returns true |
| `builtins.filterSource filter path` | Filter source tree |
| `builtins.foldl' f init list` | Strict left fold |
| `builtins.foldl f init list` | Lazy left fold |
| `builtins.any f list` | True if any element satisfies f |
| `builtins.all f list` | True if all elements satisfy f |
| `builtins.count f list` | Count elements satisfying f |
| `builtins.elem x list` | True if x is in list (uses ==) |
| `builtins.genList generator length` | Generate list of length n |

## Attribute Set Operations
| Function | Description |
|----------|-------------|
| `builtins.attrNames set` | List of attribute names (sorted) |
| `builtins.attrValues set` | List of attribute values |
| `builtins.hasAttr name set` | True if attribute exists |
| `builtins.getAttr name set` | Get attribute value (aborts if missing) |
| `builtins.setAttr name value set` | Return new set with attribute added/updated |
| `builtins.removeAttr name set` | Return new set without attribute |
| `builtins.intersectAttrs set1 set2` | Attributes present in both sets |
| `builtins.zipAttrsWith f set1 set2` | Combine attributes with function f |

## String Operations
| Function | Description |
|----------|-------------|
| `builtins.concatStringsSep sep list` | Join strings with separator |
| `builtins.split regex string` | Split string by regex |
| `builtins.match regex string` | Regex match, returns list of captures or null |
| `builtins.replaceStrings from to string` | Replace all occurrences |
| `builtins.substring start len string` | Extract substring |
| `builtins.stringLength string` | Length in characters |
| `builtins.toLower string` | Convert to lowercase |
| `builtins.toUpper string` | Convert to uppercase |
| `builtins.addErrorContext context string` | Add context to error messages |

## Path Operations
| Function | Description |
|----------|-------------|
| `builtins.path { name, path, filter, recursive, sha256 }` | Construct path reference |
| `builtins.pathExists path` | True if path exists |
| `builtins.readFile path` | Read file as string |
| `builtins.readDir path` | List directory entries |
| `builtins.fetchurl { url, sha256, ... }` | Download file |
| `builtins.fetchGit { url, ref, rev, submodules, ... }` | Fetch Git repository |
| `builtins.fetchTarball { url, sha256 }` | Fetch and extract tarball |
| `builtins.storePath path` | Convert to store path |

## Serialization
| Function | Description |
|----------|-------------|
| `builtins.toJSON value` | Convert to JSON string |
| `builtins.fromJSON string` | Parse JSON string |
| `builtins.toXML value` | Convert to XML string |
| `builtins.toFile name string` | Write string to store, return path |

## Derivation & Build
| Function | Description |
|----------|-------------|
| `builtins.derivation attrs` | Create derivation (low-level) |
| `builtins.currentSystem` | Current system platform (e.g., "x86_64-linux") |
| `builtins.currentTime` | Current Unix timestamp |
| `builtins.placeholder "out"` | Placeholder for output path |
| `builtins.addDrvOutputDependencies drv outputs` | Add output dependencies |

## Evaluation Control
| Function | Description |
|----------|-------------|
| `builtins.abort message` | Abort evaluation with error |
| `builtins.throw message` | Throw catchable error |
| `builtins.tryEval expr` | Try evaluation, return { success, value } |
| `builtins.deepSeq x y` | Evaluate x deeply, return y |
| `builtins.seq x y` | Evaluate x to WHNF, return y |
| `builtins.trace expr message` | Print message during evaluation, return expr |

## Cryptographic
| Function | Description |
|----------|-------------|
| `builtins.hashString algo string` | Hash string (md5, sha1, sha256, sha512) |
| `builtins.hashFile algo path` | Hash file contents |

## Miscellaneous
| Function | Description |
|----------|-------------|
| `builtins.getEnv name` | Get environment variable (impure) |
| `builtins.withContext context f` | Run f with error context |
| `builtins.genericClosure attrset` | Compute closure of graph |

## Experimental/Unstable
| Function | Description |
|----------|-------------|
| `builtins.experimentalFeatures` | List of enabled experimental features |
| `builtins.parseDrvName string` | Parse "name-version" into { name, version } |

## Usage Notes

### Impure Functions
`builtins.getEnv`, `builtins.currentTime`, `builtins.fetchurl`, `builtins.fetchGit` are impure - they can return different values on each invocation. Use with `--impure` flag.

### Strict vs Lazy
- `builtins.foldl'` is strict (evaluates accumulator each step)
- `builtins.foldl` is lazy (can cause space leaks)
- Prefer `foldl'` for performance

### Error Handling
```nix
# Safe attribute access
builtins.getAttr "key" { key = "value"; }  # "value"
# builtins.getAttr "missing" {}  # aborts!

# Safe with default
let set = {}; in if builtins.hasAttr "key" set then set.key else "default";

# Using tryEval
builtins.tryEval (1 / 0)  # { success = false; value = false; }
```

### Performance Tips
1. Use `builtins.elemAt` instead of `list.${index}` for dynamic indices
2. Use `builtins.hasAttr` before `builtins.getAttr` for optional attrs
3. Avoid `rec` - use `let` bindings instead
4. Use `builtins.deepSeq` to force evaluation when needed
5. `builtins.filterSource` is faster than `builtins.path` + filtering