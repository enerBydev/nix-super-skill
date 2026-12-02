import { cpSync } from "node:fs";

cpSync("src/pipelines", "dist/pipelines", { recursive: true });
