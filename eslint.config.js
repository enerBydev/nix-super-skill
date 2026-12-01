import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  { ignores: ["dist/", "node_modules/", "*.config.*", "*.config.ts", "*.test.ts", "*.bench.ts"] },
  {
    files: ["**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaVersion: 2022, sourceType: "module" },
      globals: { ...globals.node, ...globals.es2022 },
    },
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      "strict": ["error"],
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": ["error", { "argsIgnorePattern": "^_" }],
      "@typescript-eslint/consistent-type-imports": "off",
      "prefer-const": "off",
      "no-var": "off",
    },
  },
);