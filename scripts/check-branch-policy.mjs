import { pathToFileURL } from "node:url";

const version = String.raw`\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?`;
const releasePattern = new RegExp(`^release/(${version})$`);
const stagingPattern = new RegExp(`^staging/(${version})$`);
const workPattern = /^(feature|fix|docs|style|refactor|perf|test|build|ci|chore|experiment)\/[a-z0-9]+(?:[-/][a-z0-9]+)*$/;

export function validateBranchPolicy(base, head) {
  const errors = [];

  if (base === "main") {
    const allowed = releasePattern.test(head)
      || head.startsWith("hotfix/")
      || head.startsWith("release-please--branches--main--")
      || head.startsWith("dependabot/");
    if (!allowed) {
      errors.push("main accepts only release/X.Y.Z, hotfix/*, Release Please, or Dependabot security branches");
    }
  } else if (base === "develop") {
    const allowed = workPattern.test(head)
      || head.startsWith("dependabot/")
      || head.startsWith("sync/main-to-develop-");
    if (!allowed) {
      errors.push("develop accepts conventional work branches, Dependabot, or sync/main-to-develop-* branches");
    }
  } else if (releasePattern.test(base)) {
    if (!workPattern.test(head)) {
      errors.push("release branches accept only conventional stabilization branches");
    }
  } else {
    const stagingMatch = base.match(stagingPattern);
    if (stagingMatch) {
      if (head !== `release/${stagingMatch[1]}`) {
        errors.push(`${base} accepts only release/${stagingMatch[1]}`);
      }
    } else {
      errors.push(`unsupported PR base branch: ${base}`);
    }
  }

  return errors;
}

const directRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (directRun) {
  const base = process.env.BASE_REF ?? "";
  const head = process.env.HEAD_REF ?? "";
  const errors = validateBranchPolicy(base, head);

  if (errors.length > 0) {
    console.error(`Branch policy rejected ${head} -> ${base}:`);
    for (const error of errors) console.error(`- ${error}`);
    process.exit(1);
  }

  console.log(`Branch policy accepted: ${head} -> ${base}`);
}
