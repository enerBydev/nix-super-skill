// npm records the on-disk mode of every packed file, and some MCP hosts
// execute the bin target directly (npx symlinks package/dist/cli.js instead of
// using a chmodded .bin shim). tsc emits a non-executable file, so set the mode
// as the last build step, after every other script has run.

import { chmodSync, statSync } from "node:fs";

const cli = "dist/cli.js";
statSync(cli); // Fail loudly when the build order changes and the file is missing.

if (process.platform !== "win32") {
  chmodSync(cli, 0o755);
  const finalMode = statSync(cli).mode & 0o777;
  if (finalMode !== 0o755) {
    throw new Error(`${cli} is not executable after the build (mode ${finalMode.toString(8)})`);
  }
}
