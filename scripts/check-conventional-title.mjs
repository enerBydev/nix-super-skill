const title = process.env.PR_TITLE ?? process.argv[2] ?? "";
const types = ["feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore", "revert"];
const pattern = new RegExp(`^(${types.join("|")})(\\([^)]+\\))?!?: .+`);

if (!pattern.test(title)) {
  console.error(`Invalid Conventional Commit title: ${title}`);
  console.error(`Expected: <type>(optional scope): <description>. Types: ${types.join(", ")}`);
  process.exit(1);
}

console.log(`Conventional Commit title accepted: ${title}`);
