# Nix Language Reference

## Basic Syntax

### Values
- **Integers**: `42`, `-1`
- **Floats**: `3.14`, `-2.5`
- **Strings**: `"hello"`, `''multiline''`, `''${var}''` (interpolation)
- **Paths**: `./file`, `~/dir`, `/absolute`
- **Booleans**: `true`, `false`
- **Null**: `null`

### Collections
- **Lists**: `[ 1 2 3 ]`, `[ "a" "b" ]`
- **Attribute Sets**: `{ x = 1; y = 2; }`, `{ inherit x y; }`

### Operators
- **Arithmetic**: `+`, `-`, `*`, `/`, `%`
- **Comparison**: `==`, `!=`, `<`, `>`, `<=`, `>=`
- **Logical**: `&&`, `||`, `!`
- **String**: `+` (concatenation)
- **List**: `++` (concatenation)
- **Attribute Set**: `//` (merge), `.` (access), `?` (has attribute)

## Functions

### Definition
```nix
# Single argument
x: x + 1

# Multiple arguments (curried)
x: y: x + y

# Pattern matching
{ x, y ? "default", ... }: x + y

# With default
{ x, y ? 10 }: x + y
```

### Application
```nix
f x           # Apply f to x
f x y         # Apply f to x, then result to y
f { x = 1; }  # Apply f to attribute set
```

## Built-in Functions

### List Operations
- `builtins.length` - List length
- `builtins.head` - First element
- `builtins.tail` - All but first
- `builtins.map` - Map function over list
- `builtins.filter` - Filter list
- `builtins.foldl'` - Left fold (strict)
- `builtins.concatLists` - Concatenate lists
- `builtins.elem` - Check element in list
- `builtins.elemAt` - Get element at index

### Attribute Set Operations
- `builtins.attrNames` - Get attribute names
- `builtins.attrValues` - Get attribute values
- `builtins.hasAttr` - Check attribute exists
- `builtins.getAttr` - Get attribute value
- `builtins.setAttr` - Set attribute
- `builtins.removeAttr` - Remove attribute
- `builtins.intersectAttrs` - Intersect two sets

### String Operations
- `builtins.substring` - Extract substring
- `builtins.match` - Regex match
- `builtins.replaceStrings` - Replace strings
- `builtins.split` - Split string
- `builtins.concatStringsSep` - Join with separator

### Path Operations
- `builtins.path` - Construct path
- `builtins.pathExists` - Check path exists
- `builtins.readFile` - Read file as string
- `builtins.readDir` - Read directory
- `builtins.fetchurl` - Download URL
- `builtins.fetchGit` - Fetch Git repo

### Other
- `builtins.toJSON` - Convert to JSON
- `builtins.fromJSON` - Parse JSON
- `builtins.toXML` - Convert to XML
- `builtins.derivation` - Create derivation
- `builtins.import` - Import Nix file
- `builtins.abort` - Abort evaluation
- `builtins.trace` - Debug trace
- `builtins.tryEval` - Try evaluation
- `builtins.deepSeq` - Deep evaluation

## Control Flow

### Conditionals
```nix
if condition then trueBranch else falseBranch

# With let
let x = 1; in if x > 0 then "positive" else "non-positive"
```

### Let Bindings
```nix
let
  x = 1;
  y = 2;
in
  x + y

# With inherit
let inherit (import ./common.nix) foo bar; in foo + bar
```

### With Expression
```nix
with { x = 1; y = 2; };
x + y  # 3
```

### Assertions
```nix
assert condition; expression
# Fails evaluation if condition is false
```

## Modules System

### Module Definition
```nix
{ config, lib, pkgs, ... }:
{
  options.myOption = lib.mkOption {
    type = lib.types.str;
    default = "default";
    description = "My option";
  };

  config = {
    myOption = "value";
  };
}
```

### Module Merging
- Options are merged with `lib.mkMerge`
- Config values are merged with `//` (last wins)
- Use `lib.mkForce` to force a value
- Use `lib.mkDefault` for defaults

## Derivations

### Basic Derivation
```nix
derivation {
  name = "my-package";
  builder = "${bash}/bin/bash";
  args = [ ./builder.sh ];
  system = builtins.currentSystem;
}
```

### Using stdenv.mkDerivation
```nix
stdenv.mkDerivation {
  pname = "my-package";
  version = "1.0.0";
  src = ./src;
  buildInputs = [ cmake ];
  configureFlags = [ "--enable-feature" ];
}
```

## Common Patterns

### Overlay
```nix
self: super: {
  myPackage = super.myPackage.overrideAttrs (old: {
    version = "2.0.0";
  });
}
```

### Override
```nix
pkgs.myPackage.override { enableFeature = true; }
pkgs.myPackage.overrideAttrs (old: { configureFlags = [ "--enable-feature" ]; })
```

### CallPackage
```nix
pkgs.callPackage ./my-package.nix { }
```

## Anti-Patterns to Avoid

1. **Don't use `builtins.currentSystem` in package definitions** - use `lib.systems.examples` or let nixpkgs handle it
2. **Don't use `import <nixpkgs> {}` in modules** - use the `pkgs` argument
3. **Don't use `rec` unnecessarily** - prefer `let` bindings
4. **Don't use `with pkgs;` at top level** - pollutes namespace
5. **Don't use `throw`/`abort` for validation** - use `lib.mkOption` with `type.check`