import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function calculateCoreCoverage(summary, minimum = 80) {
  const totals = {
    lines: { covered: 0, total: 0 },
    statements: { covered: 0, total: 0 },
  };

  for (const [file, metrics] of Object.entries(summary)) {
    if (file === "total" || !file.replaceAll("\\", "/").includes("/src/core/")) continue;
    for (const kind of Object.keys(totals)) {
      totals[kind].covered += metrics[kind].covered;
      totals[kind].total += metrics[kind].total;
    }
  }

  if (totals.lines.total === 0 || totals.statements.total === 0) {
    throw new Error("No src/core entries found in coverage-summary.json");
  }

  const percentages = Object.fromEntries(
    Object.entries(totals).map(([kind, value]) => [kind, value.covered / value.total * 100]),
  );
  const failures = Object.entries(percentages)
    .filter(([, percentage]) => percentage < minimum)
    .map(([kind, percentage]) => `${kind}: ${percentage.toFixed(2)}% < ${minimum}%`);

  return { percentages, failures };
}

const directRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (directRun) {
  const file = process.argv[2] ?? "coverage/coverage-summary.json";
  const summary = JSON.parse(readFileSync(file, "utf8"));
  const { percentages, failures } = calculateCoreCoverage(summary);
  console.log(`Core coverage — lines: ${percentages.lines.toFixed(2)}%, statements: ${percentages.statements.toFixed(2)}%`);

  if (failures.length > 0) {
    console.error(`Core coverage gate failed (${failures.join(", ")})`);
    process.exit(1);
  }

  console.log("Core coverage gate passed (minimum 80%)");
}
