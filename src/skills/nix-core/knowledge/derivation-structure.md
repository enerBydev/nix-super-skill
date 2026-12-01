# Nix Derivation Structure

Understanding how derivations work internally.

## Derivation Basics

A **derivation** is a built object in the Nix store. It's created by evaluating a derivation expression (typically via `stdenv.mkDerivation`).

### Low-Level Derivation (`builtins.derivation`)

```nix
builtins.derivation {
  name = "hello-1.0";           # Name in store: /nix/store/xxx-hello-1.0
  system = "x86_64-linux";      # Target platform
  builder = "/nix/store/yyy-bash/bin/bash";  # Build executable
  args = [ "-c", "echo hello > $out" ];      # Arguments to builder
  # Environment variables passed to builder:
  HOME = "/homeless-shelter";
  PATH = "/nix/store/.../bin";
  # Input sources:
  src = "/nix/store/zzz-source";
  # Output specification:
  out = "/nix/store/aaa-hello-1.0";  # Set by Nix
}
```

### High-Level: `stdenv.mkDerivation`

```nix
stdenv.mkDerivation {
  pname = "hello";              # Package name (default: name)
  version = "1.0";              # Version (default: "")
  name = "hello-1.0";           # Computed: "${pname}-${version}"

  # Source
  src = ./src;                  # Local path or fetchurl/fetchGit result
  # or:
  # src = fetchurl { url = "..."; sha256 = "..."; };

  # Dependencies
  nativeBuildInputs = [ pkg-config ];    # Build-time tools (run on build machine)
  buildInputs = [ libfoo ];              # Runtime deps (libraries, headers)
  propagatedBuildInputs = [ libbar ];    # Propagated to dependents

  # Build customization
  configureFlags = [ "--enable-feature" ];
  makeFlags = [ "V=1" ];
  installFlags = [ "DESTDIR=$(out)" ];

  # Phases (override individually)
  # phases = [ "unpackPhase" "configurePhase" "buildPhase" "checkPhase" "installPhase" "fixupPhase" "distPhase" ];
  # preConfigure = '' ... '';
  # postInstall = '' ... '';

  # Meta
  meta = with lib; {
    description = "Hello world program";
    homepage = "https://example.com";
    license = licenses.mit;
    maintainers = [ maintainers.alice ];
    platforms = platforms.all;
  };
}
```

## Standard Build Phases

### 1. unpackPhase
- Extracts `src` (tarball, zip, git repo, etc.)
- Sets `$src` to extracted directory
- Runs `sourceRoot` detection

### 2. patchPhase
- Applies patches from `patches` list
- Runs `patchFlags`

### 3. configurePhase
- Runs `./configure` with `configureFlags`
- Handles `--prefix=$out`, `--host`, `--build` for cross-compilation
- Runs `preConfigure` / `postConfigure` hooks

### 4. buildPhase
- Runs `make` with `makeFlags`
- Runs `preBuild` / `postBuild` hooks

### 5. checkPhase
- Runs `make check` or `make test`
- Controlled by `doCheck` (default: true)
- Runs `preCheck` / `postCheck` hooks

### 6. installPhase
- Runs `make install` with `installFlags`
- Creates `$out` directory structure
- Runs `preInstall` / `postInstall` hooks

### 7. fixupPhase
- Strips binaries (`stripAllList`)
- Patches shebangs (`patchShebangs`)
- Removes `.la` files (`removeLibtoolArchives`)
- Runs `preFixup` / `postFixup` hooks

### 8. distPhase
- Creates source distribution tarball
- Runs `preDist` / `postDist` hooks

## Environment Variables in Builder

### Input Variables
| Variable | Description |
|----------|-------------|
| `$out` | Output path (set by Nix) |
| `$src` | Source directory (after unpack) |
| `$name` | Package name-version |
| `$pname` | Package name |
| `$version` | Package version |
| `$system` | Target system |
| `$buildInputs` | Space-separated build input paths |
| `$nativeBuildInputs` | Build-time tool paths |
| `$propagatedBuildInputs` | Propagated dep paths |
| `$NIX_BUILD_CORES` | Number of CPU cores |
| `$NIX_STORE` | Nix store path |

### Build Tools
| Variable | Description |
|----------|-------------|
| `$CC` | C compiler |
| `$CXX` | C++ compiler |
| `$AR` | Archiver |
| `$RANLIB` | Ranlib |
| `$STRIP` | Strip tool |
| `$PKG_CONFIG_PATH` | pkg-config search path |
| `$CMAKE_PREFIX_PATH` | CMake prefix path |
| `$PYTHONPATH` | Python module path |

### Output Paths
| Variable | Description |
|----------|-------------|
| `$out` | Main output |
| `$dev` | Development output (headers, libs, cmake) |
| `$doc` | Documentation output |
| `$man` | Man pages output |
| `$bin` | Binary output (if separate) |
| `$lib` | Library output (if separate) |
| `$include` | Header output (if separate) |

## Multiple Outputs

```nix
stdenv.mkDerivation {
  pname = "foo";
  version = "1.0";
  outputs = [ "out" "dev" "doc" "man" ];

  # Each output gets its own $out in installPhase
  # Files go to appropriate output based on path:
  # $out/bin/ -> bin output
  # $out/include/ -> dev output
  # $out/share/doc/ -> doc output
  # $out/share/man/ -> man output
}
```

## Cross-Compilation

```nix
# In package:
stdenv.mkDerivation {
  # ...
  # Automatically handles cross-compilation when:
  # - buildPlatform != hostPlatform
  # - Sets --host, --build, --target for configure
  # - Uses cross-compiler from nativeBuildInputs
}

# In nixpkgs config:
{
  packageOverrides = pkgs: {
    myCrossPkg = pkgs.pkgsCross.aarch64-multiplatform.myPackage;
  };
}
```

## Derivation Attributes (Internal)

When you inspect a derivation with `nix show-derivation`:

```json
{
  "name": "hello-1.0",
  "outputs": {
    "out": {
      "path": "/nix/store/aaa-hello-1.0",
      "hashAlgo": "sha256",
      "hash": "sha256-...",
      "signatures": [],
      "ca": "content-addressed"
    }
  },
  "inputSrcs": [ "/nix/store/zzz-source" ],
  "inputDrvs": {
    "/nix/store/yyy-bash.drv": [ "out" ]
  },
  "platform": "x86_64-linux",
  "builder": "/nix/store/yyy-bash/bin/bash",
  "args": [ "-c", "..." ],
  "env": {
    "PATH": "/nix/store/.../bin",
    "HOME": "/homeless-shelter",
    "src": "/nix/store/zzz-source",
    "out": "/nix/store/aaa-hello-1.0"
  },
  "system": "x86_64-linux"
}
```

## Content-Addressed Derivations (CA)

Experimental feature (`ca-derivations`):

```nix
# Enables deterministic output paths based on content hash
# Instead of: /nix/store/aaa-name-version
# Uses: /nix/store/hash-name-version
```

Benefits:
- Early cutoff (if output unchanged, skip downstream rebuilds)
- Better caching
- Reproducible output paths

## Fixed-Output Derivations

For sources with known hash:

```nix
builtins.derivation {
  name = "source";
  system = builtins.currentSystem;
  builder = builtins.fetchurl;  # Special builder
  outputHashMode = "sha256";
  outputHash = "sha256-...";
  outputHashAlgo = "sha256";
  url = "https://example.com/source.tar.gz";
}
```

## Debugging Derivations

### Inspect Derivation
```bash
nix show-derivation /nix/store/xxx-hello-1.0.drv
nix derivation show /nix/store/xxx-hello-1.0.drv
```

### Build with Debug
```bash
nix build --print-build-logs .#hello
nix build --keep-failed .#hello  # Keep build directory on failure
```

### Enter Build Environment
```bash
nix develop .#hello  # For flakes
# or
nix-shell -A hello   # Legacy
```

### Inspect Build Directory
```bash
# After --keep-failed
ls -la /tmp/nix-build-hello-1.0.drv-0/
```

## Common Derivation Patterns

### Python Package
```nix
python3Packages.buildPythonPackage {
  pname = "mypkg";
  version = "1.0";
  src = fetchPypi { inherit pname version; sha256 = "..."; };
  propagatedBuildInputs = [ python3Packages.requests ];
  doCheck = true;
}
```

### Rust Package
```nix
rustPlatform.buildRustPackage {
  pname = "myapp";
  version = "1.0";
  src = ./.;
  cargoSha256 = "sha256-...";
  nativeBuildInputs = [ pkg-config ];
  buildInputs = [ openssl ];
}
```

### Go Package
```nix
goModules.buildGoPackage {
  pname = "myapp";
  version = "1.0";
  src = ./.;
  vendorSha256 = "sha256-...";
  buildFlags = [ "-ldflags=-X main.version=${version}" ];
}
```

### Node.js Package
```nix
nodePackages.buildNodePackage {
  pname = "myapp";
  version = "1.0";
  src = fetchFromGitHub { ... };
  # Or use yarn/npm directly:
  # yarnLock = yarn.lock;
  # packageLock = package-lock.json;
}
```

## Advanced: Custom Builder

```nix
stdenv.mkDerivation {
  name = "custom";
  builder = ./my-builder.sh;
  args = [ "arg1" "arg2" ];
  # Environment available in builder:
  # $out, $src, $name, $NIX_BUILD_CORES, etc.
}
```

```bash
#!/bin/bash
# my-builder.sh
set -euo pipefail

# Create output
mkdir -p "$out/bin"
echo '#!/bin/sh' > "$out/bin/hello"
echo 'echo "Hello from custom builder!"' >> "$out/bin/hello"
chmod +x "$out/bin/hello"
```

## Best Practices

1. **Use `stdenv.mkDerivation`** - handles boilerplate, cross-compilation, hooks
2. **Separate `nativeBuildInputs` vs `buildInputs`** - enables cross-compilation
3. **Use `pname` + `version`** - enables `overrideAttrs`
4. **Define `meta`** - enables search, documentation, policy checks
5. **Use standard phases** - override `preX`/`postX` hooks instead of whole phases
6. **Pin hashes** - `sha256` for all fixed-output derivations
7. **Test with `doCheck = true`** - run tests by default
8. **Use `lib.cleanupHooks`** - for common fixups instead of custom phases