import { defineConfig } from "vitest/config";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts", "scripts/*.mjs"],
      reporter: ["text", "json", "json-summary", "html", "lcov"],
      thresholds: {
        lines: 30,
        functions: 25,
        branches: 25,
        statements: 30
      },
      exclude: ["tests/**", "dist/**", "*.config.*"]
    },
    include: ["tests/**/*.test.ts"],
    testTimeout: 30000,
    hookTimeout: 10000,
    alias: {
      "nix-super-skill": path.resolve(__dirname, "./src"),
      "@huggingface/transformers": path.resolve(__dirname, "./tests/mocks/transformers.mock.ts"),
    },
  },
  resolve: {
    alias: {
      "nix-super-skill": path.resolve(__dirname, "./src"),
      "@huggingface/transformers": path.resolve(__dirname, "./tests/mocks/transformers.mock.ts"),
    },
  },
});