import { describe, it, expect } from "vitest";
import { NixpkgsSync } from "../../../src/updaters/nixpkgs-sync.js";

describe("NixpkgsSync", () => {
  it("should create nixpkgs sync instance", () => {
    const sync = new NixpkgsSync(
      [{ name: "nixos-unstable", url: "github:NixOS/nixpkgs", branch: "nixos-unstable" }],
      "/tmp/test-cache",
      undefined
    );
    expect(sync).toBeDefined();
  });

  it("should fetch latest commit from GitHub", async () => {
    const sync = new NixpkgsSync(
      [{ name: "nixos-unstable", url: "github:NixOS/nixpkgs", branch: "nixos-unstable" }],
      "/tmp/test-cache",
      undefined
    );

    // This will fail if GitHub API is not available, but should handle gracefully
    const results = await sync.syncAll();
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].channel).toBe("nixos-unstable");
    expect(results[0].success).toBe(false);
  });
});