const reviewedInstallScripts = {
  "esbuild@0.28.2": true,
  "onnxruntime-node": false,
  "protobufjs": false,
};

export function validateInstallScriptPolicy(packageManifest) {
  const errors = [];

  for (const [name, allowed] of Object.entries(reviewedInstallScripts)) {
    if (packageManifest.allowScripts?.[name] !== allowed) {
      errors.push(`allowScripts must record the reviewed policy for ${name}=${allowed}`);
    }
  }
  if (Object.keys(packageManifest.allowScripts ?? {}).some((name) => name.startsWith("sharp@"))) {
    errors.push("allowScripts must not retain a stale sharp entry");
  }

  return errors;
}
