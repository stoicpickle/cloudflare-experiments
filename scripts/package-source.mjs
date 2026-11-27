import { execFileSync } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { publicAssets } from "./public-files.mjs";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const files = [
  "README.md",
  "LICENSE",
  ".gitignore",
  "package.json",
  "package-lock.json",
  "wrangler.jsonc",
  "vite.config.js",
  "src/experiment.js",
  "src/parcel.js",
  "src/worker.js",
  "scripts/measure.mjs",
  "scripts/package-source.mjs",
  "scripts/public-files.mjs",
  "scripts/record-demo.mjs",
  "scripts/smoke.mjs",
  "test/engine.browser-baseline.mjs",
  "test/engine.integration.mjs",
  "web/index.html",
  "web/lab.css",
  "web/style.css",
  "web/view.js",
  "web/parcel/index.html",
  "web/parcel/parcel-view.js",
  "web/parcel/parcel.css",
  ...publicAssets.map(name => `web/public/${name}`),
];
for (const file of files) {
  const path = resolve(root, file);
  if (!lstatSync(path).isFile() || realpathSync(path) !== path) {
    throw new Error(`Expected a regular project file at ${file}`);
  }
}
// Avoid publishing the build machine's filesystem owner and group.
const bsdTar = execFileSync("tar", ["--version"], { encoding: "utf8" }).includes("bsdtar");
const owner = bsdTar
  ? ["--uid", "0", "--gid", "0", "--uname", "root", "--gname", "root", "--no-xattrs", "--no-acls", "--no-fflags"]
  : ["--owner=0", "--group=0", "--numeric-owner"];
execFileSync("tar", ["-czf", "dist/presence-lab-source.tar.gz", ...owner, ...files], {
  cwd: root,
  stdio: "inherit",
});
