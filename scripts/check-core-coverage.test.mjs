import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateCoreCoverage } from "./check-core-coverage.mjs";

function file(linesCovered, linesTotal, statementsCovered, statementsTotal) {
  return {
    lines: { covered: linesCovered, total: linesTotal },
    statements: { covered: statementsCovered, total: statementsTotal },
  };
}

test("aggregates all core files and accepts exactly 80%", () => {
  const result = calculateCoreCoverage({
    total: file(1, 100, 1, 100),
    "/repo/src/core/a.ts": file(8, 10, 8, 10),
    "/repo/src/core/nested/b.ts": file(8, 10, 8, 10),
    "/repo/src/integrations/ignored.ts": file(0, 100, 0, 100),
  });
  assert.equal(result.percentages.lines, 80);
  assert.equal(result.percentages.statements, 80);
  assert.deepEqual(result.failures, []);
});

test("reports each core metric below the threshold", () => {
  const result = calculateCoreCoverage({
    "/repo/src/core/a.ts": file(7, 10, 6, 10),
  });
  assert.equal(result.failures.length, 2);
  assert.match(result.failures[0], /70\.00% < 80%/);
  assert.match(result.failures[1], /60\.00% < 80%/);
});

test("supports Windows paths and rejects missing core coverage", () => {
  const result = calculateCoreCoverage({
    "C:\\repo\\src\\core\\a.ts": file(9, 10, 9, 10),
  });
  assert.equal(result.percentages.lines, 90);
  assert.throws(() => calculateCoreCoverage({ total: file(1, 1, 1, 1) }), /No src\/core entries/);
});
