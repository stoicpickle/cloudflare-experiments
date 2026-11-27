import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { writeFile } from "node:fs/promises";
import { runExperiment } from "../src/experiment.js";
import WebSocket from "ws";

const { values } = parseArgs({
  options: {
    origin: { type: "string" },
    window: { type: "string", default: "5000" },
    repeats: { type: "string", default: "3" },
    out: { type: "string" },
  },
});
const repeats = Number(values.repeats);
const windowMs = Number(values.window);
assert(
  Number.isInteger(repeats) && repeats >= 1 && repeats <= 10,
  "repeats must be 1–10",
);
assert(
  Number.isInteger(windowMs) && windowMs >= 50 && windowMs <= 60000,
  "window must be 50–60000 ms",
);
let worker;
try {
  let host = values.origin;
  if (!host) {
    const { build } = await import("vite");
    const { unstable_dev } = await import("wrangler");
    await build({ logLevel: "warn" });
    worker = await unstable_dev("src/worker.js", {
      local: true,
      ip: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      persist: false,
      logLevel: "error",
      experimental: {
        watch: false,
        disableExperimentalWarning: true,
        disableDevRegistry: true,
      },
    });
    host = "http://" + worker.address + ":" + worker.port;
  }
  const response = await fetch(new URL("/api/version", host));
  assert.equal(response.status, 200, "Presence Lab is unavailable");
  const environment = await response.json();
  assert.equal(
    environment.app,
    "presence-lab",
    "Expected a Presence Lab deployment",
  );
  const runs = [];
  for (let i = 0; i < repeats; i++) {
    const pair = await Promise.all(
      ["before", "after"].map((order) =>
        runExperiment({ host, order, windowMs, WebSocketPolyfill: WebSocket }),
      ),
    );
    for (const run of pair) {
      assert.equal(run.phase, "complete", run.error);
      assert.equal(run.bob.note, "Radio checked — Alice");
      assert.equal(
        run.afterChangeSeen,
        true,
        "The active positive control failed",
      );
      assert.equal(
        run.connectionsClosed,
        true,
        "Client sockets did not close cleanly",
      );
      console.log(
        JSON.stringify({
          trial: i + 1,
          order: run.order,
          firstSeenMs: run.firstSeenMs,
          idleSeen: run.idleSeen,
          windowMs,
        }),
      );
      runs.push(run);
    }
  }
  if (values.out) {
    const data = {
      label: "Measured run",
      capturedAt: new Date().toISOString(),
      environment,
      runs,
    };
    await writeFile(values.out, JSON.stringify(data, null, 2) + "\n", {
      flag: "wx",
    });
  }
} finally {
  await worker?.stop();
}
