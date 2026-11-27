import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const origin = new URL(process.argv[2] || "http://127.0.0.1:8793");
async function checkMode(mode) {
  const created = await fetch(new URL("/api/parcels", origin), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
  });
  assert.equal(created.status, 202, await created.clone().text());
  const { id } = await created.json();
  const path = new URL("/api/parcels/" + id, origin);
  for (let i = 0; i < 65; i++) {
    const res = await fetch(path);
    assert.equal(res.status, 200, await res.clone().text());
    const run = await res.json();
    if (run.status === "complete") {
      assert.equal(run.parcels, mode === "keyed" ? 1 : 2);
      assert.equal(run.attempts, 2);
      assert.deepEqual(
        run.receipts.map((r) => r.response),
        [503, 200],
      );
      assert.deepEqual(
        run.receipts.map((r) => r.committed),
        [true, mode === "plain"],
      );
      assert.deepEqual(
        run.receipts.map((r) => r.appliedKey),
        [mode === "keyed", mode === "keyed"],
      );
      console.log(JSON.stringify(run));
      return;
    }
    assert(
      !["errored", "terminated"].includes(run.status),
      "Workflow " + run.status,
    );
    await delay(1100);
  }
  throw Error("Workflow did not complete before timeout");
}
for (const path of ["/", "/parcel/"]) {
  const response = await fetch(new URL(path, origin));
  assert.equal(response.status, 200);
  assert.match(
    await response.text(),
    path === "/" ? /Presence Lab/i : /Approve one parcel/i,
  );
}
await Promise.all(["plain", "keyed"].map(checkMode));
