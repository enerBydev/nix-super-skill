const publicationStepNames = [
  "Install npm CLI for Trusted Publishing",
  "Verify npm CLI for Trusted Publishing",
  "Publish to npm with provenance",
  "Verify expected npm version",
];

export function validateReleaseWorkflow(workflow) {
  const errors = [];
  const steps = workflow.jobs?.publish?.steps ?? [];
  const evaluator = steps.find((step) => step.name === "Evaluate npm publication intent");
  const script = evaluator?.run ?? "";

  if (!script.includes('[ "$NPM_PUBLISH_ENABLED" = "true" ]') || !script.includes('[ "$VERIFY_ONLY" != "true" ]')) {
    errors.push("Publication intent must use exact, case-sensitive shell checks for NPM_PUBLISH_ENABLED and verify_only");
  }

  for (const name of publicationStepNames) {
    const step = steps.find((candidate) => candidate.name === name);
    if (step?.if !== "steps.publication.outputs.enabled == 'true'") {
      errors.push(`${name} must run only when the evaluated publication output is true`);
    }
  }

  const installer = steps.find((step) => step.name === "Install npm CLI for Trusted Publishing");
  const installScript = installer?.run ?? "";
  if (!installScript.includes('npm install --prefix "$RUNNER_TEMP/npm-cli" --global npm@11.21.3')
    || !installScript.includes('"$RUNNER_TEMP/npm-cli/bin"')) {
    errors.push("npm CLI must install globally into the runner-writable RUNNER_TEMP prefix and expose its bin directory");
  }

  const npmVerification = steps.find((step) => step.name === "Verify npm CLI for Trusted Publishing");
  const npmVerificationScript = npmVerification?.run ?? "";
  const comparesVersion = /npm --version/.test(npmVerificationScript)
    && /(?:!=|==|=|-ne|-eq)[^\n]*11\.21\.3|11\.21\.3[^\n]*(?:!=|==|=|-ne|-eq)/.test(npmVerificationScript)
    && (/exit 1/.test(npmVerificationScript) || /\btest\b/.test(npmVerificationScript))
    && !/echo[^\n]*npm --version/.test(npmVerificationScript);
  if (!comparesVersion) {
    errors.push("release workflow must compare the Trusted Publishing npm CLI version and fail on a mismatch");
  }

  const installIndex = steps.findIndex((step) => step.name === "Install npm CLI for Trusted Publishing");
  const npmVerificationIndex = steps.findIndex((step) => step.name === "Verify npm CLI for Trusted Publishing");
  const publishIndex = steps.findIndex((step) => step.name === "Publish to npm with provenance");
  if (!(installIndex < npmVerificationIndex && npmVerificationIndex < publishIndex)) {
    errors.push("release workflow must install, verify, and only then publish with npm");
  }

  const verification = steps.find((step) => step.name === "Verify expected npm version");
  const verificationScript = verification?.run ?? "";
  if (!verificationScript.includes("seq 1 60") || !verificationScript.includes("sleep 15")) {
    errors.push("npm readback must allow up to 15 minutes for registry propagation");
  }

  const disabled = steps.find((step) => step.name === "Confirm publication is disabled");
  if (disabled?.if !== "steps.publication.outputs.enabled == 'false' && inputs.verify_only != true") {
    errors.push("release.yml must report a disabled publication only outside verify_only mode");
  }

  return errors;
}

export function validateChangelog(changelog) {
  const headings = changelog.match(/^## \[0\.1\.0\].*$/gm) ?? [];
  return headings.length === 1 ? [] : ["CHANGELOG.md must contain exactly one 0.1.0 release heading"];
}
