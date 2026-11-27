import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const files = [
  "README.md",
  "LICENSE",
  ".gitignore",
  "package.json",
  "package-lock.json",
  "wrangler.jsonc",
  "vite.config.js",
  "src",
  "scripts",
  "test",
  "web",
];
execFileSync("tar", ["-czf", "dist/presence-lab-source.tar.gz", ...files], {
  cwd: root,
  stdio: "inherit",
});
