import { defineConfig } from "vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { publicAssets } from "./scripts/public-files.mjs";

const file = path => fileURLToPath(new URL(path, import.meta.url));
export default defineConfig({
  root: file("./web"),
  plugins: [{
    name: "publish-listed-assets",
    apply: "build",
    generateBundle() {
      for (const name of publicAssets) {
        this.emitFile({ type: "asset", fileName: name, source: readFileSync(file("./web/public/" + name)) });
      }
    },
  }],
  build: {
    copyPublicDir: false,
    outDir: file("./dist"),
    emptyOutDir: true,
    license: { fileName: "third-party-licenses.md" },
    rolldownOptions: {
      input: { page: file("./web/index.html"), parcel: file("./web/parcel/index.html"), experiment: file("./src/experiment.js") },
      output: { entryFileNames: chunk => chunk.name === "experiment" ? "assets/experiment.js" : "assets/[name]-[hash].js" }
    }
  }
});
