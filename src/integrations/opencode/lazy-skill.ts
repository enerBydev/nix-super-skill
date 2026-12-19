// Lazily-built OpenCode skill context for the MCP stdio server.
//
// The MCP handshake (initialize) needs neither the knowledge stores nor the
// pipeline definitions, so the MCP path builds the skill on the first
// tools/list or tools/call instead of before the transport starts. The OpenCode
// plugin path keeps calling createOpenCodeSkill() eagerly.
//
// This module must stay light: it is imported by the CLI's MCP path, and it
// only type-imports the skill so the heavy module graph loads on first use.

import type { Tool } from "../../core/types.js";
import type { OpenCodeSkillContext } from "./index.js";

export interface LazyOpenCodeSkill {
  /** Resolves the full tool inventory, building the skill on first call. */
  tools(): Promise<Tool[]>;
  /** Closes the stores if (and only if) the skill was built. */
  shutdown(): Promise<void>;
  /** Whether the skill has been requested (it may still be building). */
  isInitialized(): boolean;
}

export interface LazyOpenCodeSkillOptions {
  /** Build function, injectable for tests. Defaults to the real skill. */
  create?: () => Promise<OpenCodeSkillContext>;
}

export function createLazyOpenCodeSkill(options: LazyOpenCodeSkillOptions = {}): LazyOpenCodeSkill {
  const create = options.create ?? (async () => (await import("./index.js")).createOpenCodeSkill());
  let pending: Promise<OpenCodeSkillContext> | undefined;

  const load = (): Promise<OpenCodeSkillContext> => {
    if (!pending) {
      pending = create().catch((error: unknown) => {
        // A failed build leaves nothing to shut down and can be retried.
        pending = undefined;
        throw error;
      });
    }
    return pending;
  };

  return {
    tools: async () => (await load()).tools,
    isInitialized: () => pending !== undefined,
    shutdown: async () => {
      const current = pending;
      if (!current) return;
      // Clear first so a second shutdown (SIGINT and SIGTERM) closes nothing twice.
      pending = undefined;
      // A build still in flight is awaited so its stores are closed too; a
      // failed build opened nothing that survived, so it is just dropped.
      const context = await current.catch(() => undefined);
      if (context) await context.shutdown();
    },
  };
}
