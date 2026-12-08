import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  TYPESCRIPT_7_TARGET,
  evaluateTypeScript7Readiness,
  rangeAdmitsVersion,
} from "./typescript-toolchain-policy.mjs";

function repositoryInputs() {
  const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
  return {
    packageManifest: read("../package.json"),
    lockfile: read("../package-lock.json"),
    record: read("./typescript-7-readiness.json"),
  };
}

function widenTypeScriptPeerRange(lockfile) {
  lockfile.packages["node_modules/typescript-eslint"].peerDependencies.typescript = ">=4.8.4 <8.0.0";
}

test("evaluates the recorded repository block without errors", () => {
  const inputs = repositoryInputs();
  const result = evaluateTypeScript7Readiness(inputs);
  assert.deepEqual(result.errors, []);
  assert.equal(result.state, "blocked");
  assert.equal(result.peerRange, ">=4.8.4 <6.1.0");
  assert.equal(result.declaredRange, "^5.5.0");
  assert.equal(result.lockedVersion, "5.9.3");
});

test("detects when the typescript-eslint peer range admits the target", () => {
  const inputs = repositoryInputs();
  widenTypeScriptPeerRange(inputs.lockfile);
  const result = evaluateTypeScript7Readiness(inputs);
  assert.equal(result.state, "compatible");
  assert.ok(result.errors.some((error) => error.includes("now admits TypeScript 7.0.2")));
  assert.ok(result.errors.some((error) => error.includes('set the readiness record state to "ready"')));
});

test("accepts a ready record once the peer range admits the target", () => {
  const inputs = repositoryInputs();
  widenTypeScriptPeerRange(inputs.lockfile);
  inputs.record.state = "ready";
  assert.deepEqual(evaluateTypeScript7Readiness(inputs).errors, []);
});

test("rejects a ready record while the peer range still excludes the target", () => {
  const inputs = repositoryInputs();
  inputs.record.state = "ready";
  const result = evaluateTypeScript7Readiness(inputs);
  assert.ok(result.errors.some((error) => error.includes("claims TypeScript 7.0.2 is ready")));
});

test("rejects a package.json TypeScript range that jumps ahead of the peer range", () => {
  const inputs = repositoryInputs();
  inputs.packageManifest.devDependencies.typescript = "^7.0.2";
  const result = evaluateTypeScript7Readiness(inputs);
  assert.ok(result.errors.some((error) => error.includes("requests TypeScript 7.0.2")));
});

test("rejects a stale readiness record target", () => {
  const inputs = repositoryInputs();
  inputs.record.target = "6.0.0";
  assert.ok(evaluateTypeScript7Readiness(inputs).errors.some((error) => error.includes("target must be 7.0.2")));
});

test("rejects a locked TypeScript outside the peer range", () => {
  const inputs = repositoryInputs();
  inputs.lockfile.packages["node_modules/typescript"].version = "7.0.2";
  assert.ok(evaluateTypeScript7Readiness(inputs).errors.some((error) => error.includes("does not satisfy")));
});

test("matches comparator ranges used by peer dependencies", () => {
  assert.equal(rangeAdmitsVersion(">=4.8.4 <6.1.0", "5.9.3"), true);
  assert.equal(rangeAdmitsVersion(">=4.8.4 <6.1.0", "6.0.9"), true);
  assert.equal(rangeAdmitsVersion(">=4.8.4 <6.1.0", "6.1.0"), false);
  assert.equal(rangeAdmitsVersion(">=4.8.4 <6.1.0", TYPESCRIPT_7_TARGET), false);
  assert.equal(rangeAdmitsVersion("^8.57.0 || ^9.0.0 || ^10.0.0", "10.4.1"), true);
  assert.equal(rangeAdmitsVersion("^8.57.0 || ^9.0.0 || ^10.0.0", "11.0.0"), false);
  assert.equal(rangeAdmitsVersion("^5.5.0", "5.9.3"), true);
  assert.equal(rangeAdmitsVersion("^5.5.0", "6.0.0"), false);
  assert.equal(rangeAdmitsVersion("~5.5.0", "5.5.9"), true);
  assert.equal(rangeAdmitsVersion("~5.5.0", "5.6.0"), false);
  assert.equal(rangeAdmitsVersion("5.x", "5.9.3"), true);
  assert.equal(rangeAdmitsVersion("5.x", "6.0.0"), false);
  assert.equal(rangeAdmitsVersion("*", "7.0.2"), true);
  assert.equal(rangeAdmitsVersion("1.2.3 - 2.3.4", "2.0.0"), true);
  assert.equal(rangeAdmitsVersion("1.2.3 - 2.3.4", "2.4.0"), false);
  assert.equal(rangeAdmitsVersion(">7.0.0", "7.0.1"), true);
  assert.equal(rangeAdmitsVersion(">7.0", "7.0.9"), false);
  assert.equal(rangeAdmitsVersion(">7.0", "7.1.0"), true);
});
