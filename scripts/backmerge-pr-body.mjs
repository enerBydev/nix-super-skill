import { pathToFileURL } from "node:url";

const releasePattern = /^v\d+\.\d+\.\d+(?:\+[0-9A-Za-z.-]+)?$/;

export function buildBackmergePrBody(releaseTag, syncRunUrl) {
  if (!releasePattern.test(releaseTag)) throw new Error(`Invalid stable release tag: ${releaseTag}`);

  const sourceBranch = `sync/main-to-develop-${releaseTag.replaceAll(".", "-")}`;
  const syncEvidence = syncRunUrl
    ? `Release tag validated by the [Sync Main to Develop run](${syncRunUrl}).`
    : "Release tag validated by the Sync Main to Develop workflow.";

  return `## Summary

Back-merge \`main\` into \`develop\` after GitHub Release \`${releaseTag}\`, preserving the reviewed release version and changelog updates. This is the required post-release GitFlow synchronization and has no linked feature issue.

## Branch policy

- Base branch: \`develop\`
- Source branch: \`${sourceBranch}\` (created from \`develop\`, with \`main\` merged into it)
- [x] The source and destination are allowed by \`docs/public/branching.md\`.
- [x] The PR title follows Conventional Commits.

## Verification

- [x] No local verification is claimed for this automated metadata-only back-merge; required PR CI must pass before merge.
- [x] \`npm run test:policies\` is enforced by the required PR checks.
- [x] This PR introduces no new behavior beyond the already reviewed release commits and no intentionally skipped tests.
- [x] Any workflow changes originate from already reviewed \`main\` commits; this back-merge adds no workflow edits of its own.

Evidence:

${syncEvidence}

\`\`\`text
Required CI, Dependency Review, and review conversations must be green before merging. Their results are available directly on this PR.
\`\`\`

## Documentation and impact

- [x] Existing release documentation and changelog are preserved; no additional user-facing documentation is needed for this synchronization.
- [x] Security, compatibility, and migration impact is limited to the already reviewed release commits; this PR adds no independent impact.
- [x] No credentials or private internal documentation are included.
- [x] This PR does not merge Release Please, create a tag, or publish a package by itself.

## GitFlow follow-up

- [x] This is the release back-merge. Temporary staging cleanup was completed during the release or is not applicable.

## Reviewer notes

Merge with a merge commit to preserve GitFlow topology. Do not merge until all required checks are green. If automatic merging has conflicts, resolve them in a local sync branch without force-pushing either permanent branch. No further back-merge is required for this PR.
`;
}

const directRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (directRun) {
  const body = buildBackmergePrBody(process.env.RELEASE_TAG ?? "", process.env.SYNC_RUN_URL);
  process.stdout.write(body);
}
