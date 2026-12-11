// Graph database using the embedded SQLite runtime (node:sqlite).
//
// Kuzu's npm package is deprecated and unmaintained, so this backend implements
// the graph contract with SQLite tables, indexes, recursive CTEs, and bounded
// traversal. Raw Cypher is intentionally not emulated; callers use typed methods.
// The legacy query() entry point is deprecated and throws instead of returning [].

import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { GraphQueryUnsupportedError } from "./errors.js";
import { withFileLockSync } from "./file-lock.js";
import { getLogger } from "./logger.js";
import { enableWal } from "./sqlite.js";
import { withSpan } from "./tracing.js";

// Serializes first-open initialization across processes, like the vector
// store's migration lock. Kept separate from vector-store.migration.lock so a
// process that opens both stores on one directory cannot deadlock on itself.
const INIT_LOCK_FILE = "graph.migration.lock";
const BUSY_TIMEOUT_MS = 5000;

const logger = getLogger();
const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const MAX_GRAPH_DEPTH = 4;

export interface GraphDBConfig {
  dataDir: string;
  /**
   * Allow opening a zero-byte graph.sqlite as a brand-new database. A zero-byte
   * file is normally crash or copy residue and SQLite would silently
   * initialize it empty, so it is rejected by default.
   */
  allowEmptyDatabase?: boolean;
}

export interface GraphNode {
  id: string;
  label: string;
  properties: Record<string, unknown>;
  depth?: number;
}

export interface GraphExample {
  id: string;
  description: string;
  code: string;
  repo_url: string;
  stars: number;
  language?: string;
  framework?: string;
  revision?: string;
  path?: string;
  source_url?: string;
}

export interface GraphOptionTrace {
  module: string;
  file?: string;
  type?: string;
  depth: number;
}

interface NodeRow {
  id: string;
  label: string;
  properties: string;
  depth?: number;
}

export class GraphDB {
  private db: DatabaseSync | null = null;
  private initialized = false;

  constructor(config: GraphDBConfig) {
    try {
      mkdirSync(config.dataDir, { recursive: true });
      // Serialize first-open initialization across processes. Without this,
      // several processes opening a brand-new graph at once race on
      // `journal_mode = WAL` and the schema DDL, and lose with
      // "database is locked" even though busy_timeout is set: SQLite does not
      // invoke the busy handler while changing the journal mode, and a
      // concurrent DDL transaction can outlast the timeout.
      withFileLockSync(join(config.dataDir, INIT_LOCK_FILE), () => {
        this.open(config);
      });
    } catch (error) {
      logger.error({ error }, "Graph DB initialization failed");
      this.close();
    }
  }

  private open(config: GraphDBConfig): void {
    const dbPath = join(config.dataDir, "graph.sqlite");
    // SQLite treats a zero-byte file as a brand-new database and initializes
    // it empty, which silently discards whatever the user believes is stored
    // there (a crashed process can leave a zero-byte main file while the WAL
    // still holds committed data). Refuse it unless explicitly allowed.
    if (!config.allowEmptyDatabase) {
      let size: number;
      try {
        size = statSync(dbPath).size;
      } catch {
        size = -1; // No database yet: a fresh graph is legitimate.
      }
      if (size === 0) {
        throw new Error(
          `Refusing to initialize ${dbPath}: the file exists but is empty (0 bytes). ` +
            `Delete it to start a fresh graph, or set allowEmptyDatabase to confirm.`
        );
      }
    }
    this.db = new DatabaseSync(dbPath);
    // busy_timeout first: WAL switching and the migration both take locks.
    this.db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    enableWal(this.db, BUSY_TIMEOUT_MS);
    this.db.exec("PRAGMA foreign_keys = ON");
    this.migrate();
    const health = this.db.prepare("SELECT 1 AS ok").get() as { ok?: number } | undefined;
    this.initialized = health?.ok === 1;
    if (!this.initialized) logger.warn("Graph DB health check failed");
  }

  isAvailable(): boolean {
    return this.initialized && this.db !== null;
  }

  private requireDb(): DatabaseSync {
    if (!this.db) throw new Error("Graph DB is not available");
    return this.db;
  }

  private migrate(): void {
    const db = this.requireDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS schema_version (
          version INTEGER PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS nodes (
          id TEXT PRIMARY KEY,
          label TEXT NOT NULL,
          properties TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS edges (
          from_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
          to_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
          type TEXT NOT NULL,
          properties TEXT NOT NULL DEFAULT '{}',
          updated_at TEXT NOT NULL,
          PRIMARY KEY (from_id, to_id, type)
        );
        CREATE INDEX IF NOT EXISTS nodes_label ON nodes(label);
        CREATE INDEX IF NOT EXISTS edges_from ON edges(from_id, type);
        CREATE INDEX IF NOT EXISTS edges_to ON edges(to_id, type);
        INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (1, datetime('now'));
      `);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  private nodeId(label: string, properties: Record<string, unknown>): string | null {
    if (!identifier.test(label)) {
      logger.warn({ label }, "Invalid graph node label");
      return null;
    }
    const key = typeof properties["id"] === "string"
      ? properties["id"]
      : typeof properties["name"] === "string" ? properties["name"] : undefined;
    if (!key) {
      logger.warn({ label }, "Graph node requires a string id or name");
      return null;
    }
    return `${label}:${key}`;
  }

  private findNodeId(label: string, key: string, value: string): string | null {
    if (!identifier.test(label) || !identifier.test(key)) return null;
    const row = this.requireDb()
      .prepare("SELECT id FROM nodes WHERE label = ? AND json_extract(properties, ?) = ? LIMIT 1")
      .get(label, `$.${key}`, value) as { id?: string } | undefined;
    return row?.id ?? null;
  }

  /**
   * @deprecated Raw Cypher is not supported by the SQLite graph backend.
   * Use `expand`, `findExamples`, or `traceOption` instead. This method will
   * be removed in a future release.
   * @throws {GraphQueryUnsupportedError} Always; raw Cypher is never executed.
   */
  async query(_cypher: string, _params: Record<string, unknown> = {}): Promise<never> {
    return withSpan("graph.query", async (_span) => {
      throw new GraphQueryUnsupportedError();
    });
  }

  async upsertNode(label: string, properties: Record<string, unknown>): Promise<void> {
    return withSpan("graph.upsert_node", async (_span) => {
      if (!this.isAvailable()) return;
      const id = this.nodeId(label, properties);
      if (!id) return;
      try {
        this.requireDb().prepare(`
          INSERT INTO nodes (id, label, properties, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            properties = json_patch(nodes.properties, excluded.properties),
            updated_at = excluded.updated_at
        `).run(id, label, JSON.stringify(properties), new Date().toISOString());
      } catch (error) {
        logger.error({ error, label }, "Upsert node failed");
      }
    });
  }

  async upsertRelationship(
    fromLabel: string,
    fromKey: string,
    fromValue: string,
    relType: string,
    toLabel: string,
    toKey: string,
    toValue: string
  ): Promise<void> {
    return withSpan("graph.upsert_rel", async (_span) => {
      if (!this.isAvailable() || !identifier.test(relType)) return;
      try {
        const fromId = this.findNodeId(fromLabel, fromKey, fromValue);
        const toId = this.findNodeId(toLabel, toKey, toValue);
        if (!fromId || !toId) {
          logger.warn({ fromLabel, fromValue, relType, toLabel, toValue }, "Relationship endpoints not found");
          return;
        }
        this.requireDb().prepare(`
          INSERT INTO edges (from_id, to_id, type, properties, updated_at) VALUES (?, ?, ?, '{}', ?)
          ON CONFLICT(from_id, to_id, type) DO UPDATE SET updated_at = excluded.updated_at
        `).run(fromId, toId, relType, new Date().toISOString());
      } catch (error) {
        logger.error({ error, relType }, "Upsert relationship failed");
      }
    });
  }

  async expand(nodeIds: string[], options: { depth?: number; relations?: string[] } = {}): Promise<GraphNode[]> {
    return withSpan("graph.expand", async (_span) => {
      if (!this.isAvailable()) return [];
      const ids = nodeIds.filter((id) => typeof id === "string" && id.length > 0).slice(0, 100);
      if (ids.length === 0) return [];

      const depth = Math.max(1, Math.min(options.depth ?? 2, MAX_GRAPH_DEPTH));
      const relations = (options.relations ?? []).filter((relation) => identifier.test(relation)).slice(0, 20);
      const placeholders = ids.map(() => "?").join(", ");
      const relationClause = relations.length > 0
        ? `AND e.type IN (${relations.map(() => "?").join(", ")})`
        : "";

      try {
        const rows = this.requireDb().prepare(`
          WITH RECURSIVE start(id) AS (
            SELECT id FROM nodes
            WHERE id IN (${placeholders}) OR json_extract(properties, '$.itemId') IN (${placeholders})
          ), reachable(id, depth) AS (
            SELECT id, 0 FROM start
            UNION
            SELECT CASE WHEN e.from_id = r.id THEN e.to_id ELSE e.from_id END, r.depth + 1
            FROM reachable r
            JOIN edges e ON e.from_id = r.id OR e.to_id = r.id
            WHERE r.depth < ? ${relationClause}
          )
          SELECT n.id, n.label, n.properties, MIN(r.depth) AS depth
          FROM reachable r JOIN nodes n ON n.id = r.id
          WHERE r.depth > 0
          GROUP BY n.id, n.label, n.properties
          ORDER BY depth, n.id
        `).all(...ids, ...ids, depth, ...relations) as unknown as NodeRow[];

        return rows.map((row) => ({
          id: row.id,
          label: row.label,
          properties: JSON.parse(row.properties) as Record<string, unknown>,
          depth: row.depth,
        }));
      } catch (error) {
        logger.error({ error, nodeIds }, "Graph expand failed");
        return [];
      }
    });
  }

  async findExamples(
    packageName: string,
    options: { language?: string; framework?: string; limit?: number } = {}
  ): Promise<GraphExample[]> {
    if (!this.isAvailable() || !packageName) return [];
    const limit = Math.max(1, Math.min(options.limit ?? 5, 50));
    const filters: string[] = [];
    const params: Array<string | number> = [packageName];
    if (options.language) {
      filters.push("json_extract(ex.properties, '$.language') = ?");
      params.push(options.language);
    }
    if (options.framework) {
      filters.push("json_extract(ex.properties, '$.framework') = ?");
      params.push(options.framework);
    }
    params.push(limit);

    try {
      const rows = this.requireDb().prepare(`
        SELECT ex.properties FROM edges e
        JOIN nodes p ON p.id = e.to_id
        JOIN nodes ex ON ex.id = e.from_id
        WHERE e.type = 'EXAMPLE_OF' AND p.label = 'Package'
          AND json_extract(p.properties, '$.name') = ?
          ${filters.length > 0 ? `AND ${filters.join(" AND ")}` : ""}
        ORDER BY json_extract(ex.properties, '$.stars') DESC, ex.id
        LIMIT ?
      `).all(...params) as Array<{ properties: string }>;

      return rows.map((row) => {
        const properties = JSON.parse(row.properties) as Record<string, unknown>;
        return {
          id: String(properties["id"] ?? ""),
          description: String(properties["description"] ?? ""),
          code: String(properties["code"] ?? ""),
          repo_url: String(properties["repo_url"] ?? ""),
          stars: Number(properties["stars"] ?? 0),
          ...(typeof properties["language"] === "string" ? { language: properties["language"] } : {}),
          ...(typeof properties["framework"] === "string" ? { framework: properties["framework"] } : {}),
          ...(typeof properties["revision"] === "string" ? { revision: properties["revision"] } : {}),
          ...(typeof properties["path"] === "string" ? { path: properties["path"] } : {}),
          ...(typeof properties["source_url"] === "string" ? { source_url: properties["source_url"] } : {}),
        };
      });
    } catch (error) {
      logger.error({ error, packageName }, "Find examples failed");
      return [];
    }
  }

  async traceOption(optionName: string): Promise<GraphOptionTrace[]> {
    if (!this.isAvailable() || !optionName) return [];
    const optionId = this.findNodeId("Option", "name", optionName);
    if (!optionId) return [];

    try {
      const rows = this.requireDb().prepare(`
        WITH RECURSIVE modules(id, depth) AS (
          SELECT e.from_id, 1 FROM edges e WHERE e.to_id = ? AND e.type = 'CONFIGURES'
          UNION
          SELECT e.from_id, m.depth + 1
          FROM modules m JOIN edges e ON e.to_id = m.id AND e.type = 'CONFIGURES'
          WHERE m.depth < 5
        )
        SELECT n.properties, MIN(m.depth) AS depth
        FROM modules m JOIN nodes n ON n.id = m.id
        WHERE n.label = 'Module'
        GROUP BY n.id, n.properties
        ORDER BY depth
      `).all(optionId) as Array<{ properties: string; depth: number }>;

      return rows.map((row) => {
        const properties = JSON.parse(row.properties) as Record<string, unknown>;
        return {
          module: String(properties["name"] ?? ""),
          file: typeof properties["file"] === "string" ? properties["file"] : undefined,
          type: typeof properties["type"] === "string" ? properties["type"] : undefined,
          depth: row.depth,
        };
      });
    } catch (error) {
      logger.error({ error, optionName }, "Trace option failed");
      return [];
    }
  }

  getStats(): { nodes: number; edges: number } {
    if (!this.isAvailable()) return { nodes: 0, edges: 0 };
    const nodes = this.requireDb().prepare("SELECT COUNT(*) AS count FROM nodes").get() as { count?: number };
    const edges = this.requireDb().prepare("SELECT COUNT(*) AS count FROM edges").get() as { count?: number };
    return { nodes: nodes.count ?? 0, edges: edges.count ?? 0 };
  }

  close(): void {
    this.db?.close();
    this.db = null;
    this.initialized = false;
  }
}
