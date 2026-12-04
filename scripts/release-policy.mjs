const publicationStepNames = [
  "Install npm CLI for Trusted Publishing",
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
