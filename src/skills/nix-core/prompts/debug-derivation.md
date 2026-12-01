# Debug Derivation Prompt

Use this prompt when a Nix derivation fails to build.

## Context Gathering

First, collect:
1. **Error message** - Full build log
2. **Derivation path** - `.#package` or flake output
3. **System** - `x86_64-linux`, `aarch64-linux`, etc.
4. **Nix version** - `nix --version`

## Diagnostic Steps

### 1. Check Build Log
```bash
nix build .#package --print-build-logs 2>&1 | tail -100
```

### 2. Keep Failed Build Directory
```bash
nix build .#package --keep-failed
# Then inspect:
ls -la /tmp/nix-build-*/  # Find the build dir
cat /tmp/nix-build-*/config.log  # For configure failures
```

### 3. Enter Build Environment
```bash
nix develop .#package
# Or for specific phase:
nix develop .#package -c bash -c 'cd $TMPDIR && source setup-env && configurePhase'
```

### 4. Check Dependencies
```bash
nix show-derivation .#package | jq '.inputDrvs'
nix why-depends .#package .#dependency
```

## Common Failure Patterns

### Configure Fails
- Missing `nativeBuildInputs` (pkg-config, autoconf, cmake)
- Wrong `configureFlags` for cross-compilation
- Missing library in `buildInputs` (check `PKG_CONFIG_PATH`)

### Compile Fails
- Missing headers in `buildInputs`
- C++ standard mismatch (`-std=c++17`)
- Architecture flags (`-march=native` breaks cross-compilation)

### Link Fails
- Missing library in `buildInputs`
- Wrong library order (circular deps)
- RPATH issues (use `addRpath` or `patchELF`)

### Test Fails
- Missing test dependencies
- Tests require network/display (use `doCheck = false` temporarily)
- Flaky tests (check upstream)

### Install Fails
- `DESTDIR` not respected
- Missing `$out` directory creation
- Permission issues

### Fixup Fails
- Stripping breaks binaries (use `dontStrip = true`)
- Shebang patching fails (non-standard interpreters)
- `.la` file removal breaks libtool (use `dontRemoveLibtoolArchives = true`)

## Quick Fixes

| Issue | Fix |
|-------|-----|
| Missing pkg-config | Add `pkg-config` to `nativeBuildInputs` |
| Missing cmake | Add `cmake` to `nativeBuildInputs` |
| Missing autotools | Add `autoconf`, `automake`, `libtool` to `nativeBuildInputs` |
| Cross-compile fails | Check `configureFlags` for `--host`/`--build` |
| C++17 required | Add `cxxStd = 17;` |
| Fortran needed | Add `gcc-fortran` to `nativeBuildInputs` |
| Java needed | Add `jdk` to `nativeBuildInputs` |
| Rust needed | Use `rustPlatform.buildRustPackage` |
| Go modules | Use `goModules.buildGoPackage` |
| Python package | Use `python3Packages.buildPythonPackage` |

## Advanced Debugging

### Override Build Phase
```nix
# In override:
{ buildPhase = ''
  make V=1  # Verbose make
  # Or add debug flags:
  export CFLAGS="-O0 -g"
  make
''; }
```

### Use `buildEnv` for Interactive Debug
```bash
nix build .#package --keep-failed
cd /tmp/nix-build-*/source
nix develop --command bash
# Now you're in the build env with all deps available
```

### Check `config.log` for Autotools
```bash
grep -A 20 "configure:.*failed" config.log
```

### Verify Store Paths
```bash
nix path-info -r /nix/store/xxx-package.drv
nix ls /nix/store/xxx-package.drv
```

## Reporting

When asking for help, include:
1. Full error message (not truncated)
2. `nix --version`
3. `nixpkgs` commit/revision
4. Minimal reproduction (flake.nix or package.nix)
5. What you've tried
6. System architecture

## Tools Available

- `tools.nix.build` - Build with structured output
- `tools.nix.eval` - Evaluate derivation attributes
- `tools.nix.option` - Check NixOS options
- `tools.nix.doctor` - Environment health check