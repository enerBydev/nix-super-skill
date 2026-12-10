import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GraphDB } from "../../../src/core/graph-db.js";
import { GraphQueryUnsupportedError } from "../../../src/core/errors.js";

let dataDir: string;
let graph: GraphDB;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "graph-db-"));
  graph = new GraphDB({ dataDir });
});

afterEach(async () => {
  graph.close();
  await rm(dataDir, { recursive: true, force: true });
});

describe("GraphDB SQLite backend", () => {
  it("initializes a real embedded database", () => {
    expect(graph.isAvailable()).toBe(true);
    expect(graph.getStats()).toEqual({ nodes: 0, edges: 0 });
  });

  it("persists nodes and edges across a reopen", async () => {
    await graph.upsertNode("Module", { name: "postgresql", file: "postgresql.nix" });
    await graph.upsertNode("Option", { itemId: "opt-1", name: "services.postgresql.enable" });
    await graph.upsertRelationship(
      "Module", "name", "postgresql",
      "CONFIGURES",
      "Option", "name", "services.postgresql.enable"
    );
    expect(graph.getStats()).toEqual({ nodes: 2, edges: 1 });

    graph.close();
    graph = new GraphDB({ dataDir });
    expect(graph.getStats()).toEqual({ nodes: 2, edges: 1 });
  });

  it("expands from an item id through bounded explicit relations", async () => {
    await graph.upsertNode("Module", { name: "postgresql", file: "postgresql.nix" });
    await graph.upsertNode("Option", { itemId: "opt-1", name: "services.postgresql.enable" });
    await graph.upsertRelationship(
      "Module", "name", "postgresql",
      "CONFIGURES",
      "Option", "name", "services.postgresql.enable"
    );

    const related = await graph.expand(["opt-1"], { depth: 1, relations: ["CONFIGURES"] });
    expect(related).toHaveLength(1);
    expect(related[0]).toMatchObject({ label: "Module", depth: 1 });
    expect(related[0]?.properties["name"]).toBe("postgresql");

    expect(await graph.expand(["opt-1"], { depth: 1, relations: ["OTHER"] })).toEqual([]);
    expect(await graph.expand(["opt-1"], { depth: 0 })).toHaveLength(1);
  });

  it("traces modules that configure an option", async () => {
    await graph.upsertNode("Module", { name: "postgresql", file: "postgresql.nix", type: "service" });
    await graph.upsertNode("Option", { name: "services.postgresql.enable" });
    await graph.upsertRelationship(
      "Module", "name", "postgresql",
      "CONFIGURES",
      "Option", "name", "services.postgresql.enable"
    );

    expect(await graph.traceOption("services.postgresql.enable")).toEqual([
      { module: "postgresql", file: "postgresql.nix", type: "service", depth: 1 },
    ]);
    expect(await graph.traceOption("services.missing.enable")).toEqual([]);
  });

  it("finds examples linked to a package with filters", async () => {
    await graph.upsertNode("Package", { name: "postgresql" });
    await graph.upsertNode("Example", {
      id: "example-1",
      description: "PostgreSQL with flakes",
      code: "{ services.postgresql.enable = true; }",
      repo_url: "https://github.com/example/repo",
      source_url: "https://github.com/example/repo/blob/rev1/examples/postgresql.nix",
      revision: "rev1",
      path: "examples/postgresql.nix",
      stars: 42,
      language: "Nix",
      framework: "flake",
    });
    await graph.upsertRelationship(
      "Example", "id", "example-1",
      "EXAMPLE_OF",
      "Package", "name", "postgresql"
    );

    expect(await graph.findExamples("postgresql", { language: "Nix" })).toEqual([
      {
        id: "example-1",
        description: "PostgreSQL with flakes",
        code: "{ services.postgresql.enable = true; }",
        repo_url: "https://github.com/example/repo",
        stars: 42,
        language: "Nix",
        framework: "flake",
        revision: "rev1",
        path: "examples/postgresql.nix",
        source_url: "https://github.com/example/repo/blob/rev1/examples/postgresql.nix",
      },
    ]);
    expect(await graph.findExamples("postgresql", { language: "Rust" })).toEqual([]);
  });

  it("rejects raw Cypher explicitly instead of returning an empty array", async () => {
    await expect(graph.query("MATCH (n) RETURN n")).rejects.toBeInstanceOf(GraphQueryUnsupportedError);
    await expect(graph.query("MATCH (n) RETURN n")).rejects.toThrow(/does not support raw Cypher/i);
  });

  it("rejects raw Cypher even when the graph backend is unavailable", async () => {
    graph.close();
    await expect(graph.query("MATCH (n) RETURN n")).rejects.toBeInstanceOf(GraphQueryUnsupportedError);
  });

  it("ignores nodes without a stable key and closes idempotently", async () => {
    await graph.upsertNode("Package", { version: "1.0.0" });
    expect(graph.getStats()).toEqual({ nodes: 0, edges: 0 });
    graph.close();
    graph.close();
    expect(graph.isAvailable()).toBe(false);
  });

  it("refuses to silently reinitialize a zero-byte graph database", async () => {
    graph.close();
    const dbPath = join(dataDir, "graph.sqlite");
    await writeFile(dbPath, "");

    graph = new GraphDB({ dataDir });
    expect(graph.isAvailable()).toBe(false);
    expect((await readFile(dbPath)).byteLength).toBe(0);

    graph = new GraphDB({ dataDir, allowEmptyDatabase: true });
    expect(graph.isAvailable()).toBe(true);
  });
});
