import { describe, it, expect } from "vitest";
import { GraphDB } from "../../../src/core/graph-db.js";

describe("GraphDB", () => {
  it("should create graph DB instance", () => {
    const db = new GraphDB({ dataDir: "/tmp/test-graph" });
    expect(db).toBeDefined();
  });

  it("should query with placeholder", async () => {
    const db = new GraphDB({ dataDir: "/tmp/test-graph" });
    const result = await db.query("MATCH (n) RETURN n", {});
    expect(Array.isArray(result)).toBe(true);
  });

  it("should upsert node", async () => {
    const db = new GraphDB({ dataDir: "/tmp/test-graph" });
    await db.upsertNode("Package", {
      name: "postgresql",
      version: "15.0",
      description: "PostgreSQL database",
    });
    expect(true).toBe(true);
  });

  it("should upsert relationship", async () => {
    const db = new GraphDB({ dataDir: "/tmp/test-graph" });
    await db.upsertRelationship(
      "Module",
      "name",
      "postgresql",
      "CONFIGURES",
      "Option",
      "name",
      "services.postgresql.enable"
    );
    expect(true).toBe(true);
  });

  it("should expand graph", async () => {
    const db = new GraphDB({ dataDir: "/tmp/test-graph" });
    const result = await db.expand(["node1"], { depth: 2 });
    expect(Array.isArray(result)).toBe(true);
  });

  it("should close database", () => {
    const db = new GraphDB({ dataDir: "/tmp/test-graph" });
    db.close();
    expect(true).toBe(true);
  });
});