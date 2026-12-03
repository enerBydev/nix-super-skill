import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./check-conventional-title.mjs", import.meta.url));

function validate(title) {
  return spawnSync(process.execPath, [script, title], { encoding: "utf8" }).status;
}

for (const title of [
  "feat: add API",
  "chore(main): release 0.2.0",
  "feat!: change API",
  "feat(api)!: change API",
]) {
  test(`accepts ${title}`, () => {
    assert.equal(validate(title), 0);
  });
}

for (const title of ["invalid title", "unknown: change", "feat:add API", "feat: "]) {
  test(`rejects ${JSON.stringify(title)}`, () => {
    assert.equal(validate(title), 1);
  });
}
