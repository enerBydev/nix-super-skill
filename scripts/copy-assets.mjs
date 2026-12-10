import { cpSync } from "node:fs";

cpSync("src/pipelines", "dist/pipelines", { recursive: true });
cpSync("src/skills/nix-flakes/templates", "dist/skills/nix-flakes/templates", { recursive: true });
