import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import YAML from "yaml";

const config = YAML.parse(readFileSync(".coderabbit.yaml", "utf8"));

test("keeps CodeRabbit feedback advisory without blocking commit statuses", () => {
  assert.equal(config.reviews.review_progress, false);
  assert.equal(config.reviews.commit_status, false);
  assert.equal(config.reviews.review_status, true);
  assert.equal(config.reviews.auto_review.enabled, true);
});

test("limits automatic review consumption and avoids PR description edits", () => {
  assert.equal(config.reviews.auto_review.auto_pause_after_reviewed_commits, 1);
  assert.equal(config.reviews.high_level_summary_in_walkthrough, true);
  assert.ok(config.reviews.auto_review.ignore_title_keywords.includes("chore(release):"));
  assert.ok(config.reviews.auto_review.ignore_title_keywords.includes("chore: sync main into develop"));
  assert.ok(config.reviews.auto_review.ignore_usernames.includes("dependabot[bot]"));
  assert.ok(config.reviews.auto_review.ignore_usernames.includes("github-actions[bot]"));
});
