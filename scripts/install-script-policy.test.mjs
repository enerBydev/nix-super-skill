import assert from "node:assert/strict";
import test from "node:test";
import { validateInstallScriptPolicy } from "./install-script-policy.mjs";

function reviewedManifest() {
  return {
    allowScripts: {
      "esbuild@0.28.2": true,
      "onnxruntime-node": false,
      "protobufjs": false,
    },
  };
}

test("accepts the reviewed install script policy", () => {
  assert.deepEqual(validateInstallScriptPolicy(reviewedManifest()), []);
});

test("rejects a missing reviewed entry", () => {
  const manifest = reviewedManifest();
  delete manifest.allowScripts["onnxruntime-node"];
  const errors = validateInstallScriptPolicy(manifest);
  assert.ok(errors.some((error) => error.includes("onnxruntime-node=false")));
});

test("rejects an inverted reviewed entry", () => {
  const manifest = reviewedManifest();
  manifest.allowScripts["esbuild@0.28.2"] = false;
  manifest.allowScripts["protobufjs"] = true;
  const errors = validateInstallScriptPolicy(manifest);
  assert.ok(errors.some((error) => error.includes("esbuild@0.28.2=true")));
  assert.ok(errors.some((error) => error.includes("protobufjs=false")));
});

test("rejects a stale sharp approval", () => {
  const manifest = reviewedManifest();
  manifest.allowScripts["sharp@0.32.6"] = true;
  assert.ok(validateInstallScriptPolicy(manifest).some((error) => error.includes("stale sharp entry")));
});
