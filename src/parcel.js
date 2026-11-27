import { DurableObject, WorkflowEntrypoint } from "cloudflare:workers";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXPIRY_MS = 60 * 60 * 1000;
const headers = { "Cache-Control": "no-store" };
const json = (value, init = {}) => Response.json(value, { ...init, headers });
const ledgerFor = (env, id) => env.PARCEL_LEDGER.get(env.PARCEL_LEDGER.idFromName(id));

// One isolated SQLite ledger per synthetic run. Its only receiver operation is
// hard-coded below; it cannot call external services or process arbitrary data.
export class ParcelLedger extends DurableObject {
  ensureRunSchema() {
    const sql = this.ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS run (id TEXT PRIMARY KEY, mode TEXT NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS parcels (id INTEGER PRIMARY KEY AUTOINCREMENT, operation_key TEXT UNIQUE, parcel TEXT NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS receipts (attempt INTEGER PRIMARY KEY, parcel TEXT NOT NULL, committed INTEGER NOT NULL, response INTEGER NOT NULL, applied_key INTEGER NOT NULL)`);
  }

  async takeQuota() {
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS daily_quota (day TEXT PRIMARY KEY, count INTEGER NOT NULL)`);
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const nextDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    const allowed = this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      sql.exec("DELETE FROM daily_quota WHERE day != ?", day);
      sql.exec("INSERT OR IGNORE INTO daily_quota (day, count) VALUES (?, 0)", day);
      sql.exec("UPDATE daily_quota SET count = count + 1 WHERE day = ? AND count < 120", day);
      return sql.exec("SELECT changes() AS count").toArray()[0].count === 1;
    });
    await this.ctx.storage.setAlarm(nextDay);
    return { allowed, retryAfter: Math.max(1, Math.ceil((nextDay - Date.now()) / 1000)) };
  }

  async initialize(id, mode) {
    this.ensureRunSchema();
    this.ctx.storage.sql.exec("INSERT INTO run (id, mode) VALUES (?, ?)", id, mode);
    await this.ctx.storage.setAlarm(Date.now() + EXPIRY_MS);
  }

  async fetch(request) {
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    const receivedKey = request.headers.get("Idempotency-Key");
    const result = this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      const run = sql.exec("SELECT id, mode FROM run").toArray()[0];
      if (!run) throw new Error("Run not found");
      const attempt = sql.exec("SELECT COUNT(*) AS count FROM receipts").toArray()[0].count + 1;
      const expectedKey = `approval:${run.id}`;
      if ((run.mode === "keyed" && receivedKey !== expectedKey) || (run.mode === "plain" && receivedKey !== null)) {
        throw new Error("Unexpected idempotency key");
      }
      const operationKey = receivedKey;
      const parcel = "Fictional parcel approval";
      // A unique key and INSERT OR IGNORE make the dedupe decision and write
      // atomic at the receiver. NULL keys deliberately do not dedupe.
      sql.exec("INSERT OR IGNORE INTO parcels (operation_key, parcel) VALUES (?, ?)", operationKey, parcel);
      const committed = sql.exec("SELECT changes() AS count").toArray()[0].count === 1;
      const response = attempt === 1 ? 503 : 200;
      sql.exec("INSERT INTO receipts (attempt, parcel, committed, response, applied_key) VALUES (?, ?, ?, ?, ?)", attempt, parcel, committed ? 1 : 0, response, operationKey ? 1 : 0);
      return { attempt, parcel, committed, response, appliedKey: Boolean(operationKey) };
    });
    return json(result, { status: result.response });
  }

  async snapshot() {
    const sql = this.ctx.storage.sql;
    const exists = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'run'").toArray().length;
    if (!exists) return null;
    const run = sql.exec("SELECT id, mode FROM run").toArray()[0];
    if (!run) return null;
    const receipts = sql.exec("SELECT attempt, parcel, committed, response, applied_key FROM receipts ORDER BY attempt").toArray()
      .map(({ applied_key, ...row }) => ({ ...row, committed: Boolean(row.committed), appliedKey: Boolean(applied_key) }));
    const parcels = sql.exec("SELECT COUNT(*) AS count FROM parcels").toArray()[0].count;
    return { ...run, status: receipts.some((row) => row.response === 200) ? "complete" : "running", receipts, parcels, attempts: receipts.length };
  }

  async alarm() {
    // Schema is created lazily. Expiry can release all storage for this run.
    await this.ctx.storage.deleteAll();
  }
}

export class ParcelWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    const { id, mode } = event.payload;
    return step.do("send fictional parcel approval", {
      retries: { limit: 2, delay: "2 seconds", backoff: "constant" },
      timeout: "30 seconds",
    }, async () => {
      const response = await ledgerFor(this.env, id).fetch("https://ledger.internal/approval", {
        method: "POST",
        headers: mode === "keyed" ? { "Idempotency-Key": `approval:${id}` } : {},
      });
      if (!response.ok) throw new Error(`Receiver returned ${response.status} after processing`);
      return response.json();
    });
  }
}

export async function routeParcel(request, env) {
  const url = new URL(request.url);
  if (url.pathname === "/api/parcels") {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, { status: 405 });
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) return json({ error: "Origin mismatch" }, { status: 403 });
    let body;
    try {
      const text = await request.text();
      if (text.length > 1024) return json({ error: "Request too large" }, { status: 413 });
      body = JSON.parse(text);
    } catch {
      return json({ error: "Expected JSON" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1 || !["plain", "keyed"].includes(body.mode)) {
      return json({ error: "Expected mode plain or keyed" }, { status: 400 });
    }
    const quota = await ledgerFor(env, "daily-quota").takeQuota();
    if (!quota.allowed) return Response.json({ error: "Daily limit reached" }, {
      status: 429, headers: { ...headers, "Retry-After": String(quota.retryAfter) },
    });
    const id = crypto.randomUUID();
    await ledgerFor(env, id).initialize(id, body.mode);
    try {
      await env.PARCEL_WORKFLOW.create({ id, params: { id, mode: body.mode } });
    } catch (error) {
      console.error("Could not start parcel workflow", error);
      return json({ error: "Could not start workflow" }, { status: 500 });
    }
    return json({ id }, { status: 202 });
  }
  if (url.pathname.startsWith("/api/parcels/")) {
    if (request.method !== "GET") return json({ error: "Method not allowed" }, { status: 405 });
    const id = url.pathname.slice("/api/parcels/".length);
    if (!UUID.test(id)) return json({ error: "Invalid run ID" }, { status: 400 });
    const snapshot = await ledgerFor(env, id).snapshot();
    if (!snapshot) return json({ error: "Run not found or expired" }, { status: 404 });
    const instance = await env.PARCEL_WORKFLOW.get(id);
    const state = await instance.status();
    snapshot.status = state.status;
    return json(snapshot);
  }
  return null;
}
