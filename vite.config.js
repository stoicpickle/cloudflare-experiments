import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const file = path => fileURLToPath(new URL(path, import.meta.url));
export default defineConfig({
  root: file("./web"),
  build: {
    outDir: file("./dist"),
    emptyOutDir: true,
    license: { fileName: "third-party-licenses.md" },
    rolldownOptions: {
      input: { page: file("./web/index.html"), parcel: file("./web/parcel/index.html"), experiment: file("./src/experiment.js") },
      output: { entryFileNames: chunk => chunk.name === "experiment" ? "assets/experiment.js" : "assets/[name]-[hash].js" }
    }
  }
});
