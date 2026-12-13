import { cpSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

cpSync("src/pipelines", "dist/pipelines", { recursive: true });
cpSync("src/skills/nix-flakes/templates", "dist/skills/nix-flakes/templates", { recursive: true });

// Ship every skill's knowledge documents at dist/knowledge/<skill>/ so the
// packaged knowledge bootstrap can index them without the repository checkout.
mkdirSync("dist/knowledge", { recursive: true });
for (const skill of readdirSync("src/skills").sort()) {
  const knowledge = join("src/skills", skill, "knowledge");
  if (!statSync(knowledge, { throwIfNoEntry: false })?.isDirectory()) continue;
  cpSync(knowledge, join("dist/knowledge", skill), { recursive: true });
}
