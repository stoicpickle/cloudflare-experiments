import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const host = process.argv[2] ?? 'http://127.0.0.1:8793';
const windowMs = Number(process.argv[3] ?? 40000);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const trials = Array.from({ length: 3 }, (_, index) => ['before', 'after'].map((order) => ({ trial: index + 1, order }))).flat();
  console.log(`Starting six isolated browser trials, ${windowMs} ms idle in each unique room.`);
  const runs = await Promise.all(trials.map(async ({ trial, order }) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(host);
      const result = await page.evaluate(async ({ host, order, windowMs }) => {
        const { runExperiment } = await import('/assets/experiment.js');
        return runExperiment({ host, order, windowMs });
      }, { host, order, windowMs });
      await context.close();
      if (result.phase !== 'complete') console.log(JSON.stringify({ invalidTrial: trial, result }));
      assert.equal(result.phase, 'complete', result.error);
      assert.equal(result.alice.note, 'Radio checked — Alice');
      assert.equal(result.bob.note, 'Radio checked — Alice');
      assert.equal(result.idleViews.alice.connected, true);
      assert.equal(result.idleViews.bob.connected, true);
      assert.equal(result.connectionsClosed, true);
      assert.equal(typeof result.idleSeen, 'boolean');
      assert.equal(typeof result.afterChangeSeen, 'boolean');
      assert.ok(result.elapsedMs >= windowMs);
      assert.ok(result.firstSeenMs === null || result.firstSeenMs >= 0);
      console.log(JSON.stringify({ trial, order, firstSeenMs: result.firstSeenMs, idleSeen: result.idleSeen, afterChangeSeen: result.afterChangeSeen, connectionsClosed: result.connectionsClosed }));
      return { ...result, trial };
  }));
  assert.equal(new Set(runs.map(({ room }) => room)).size, 6);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(host).hostname);
  const baseline = {
    label: `Measured ${local ? "local" : "Cloudflare"} baseline — six Chromium trials, ${windowMs / 1000}-second idle windows`,
    environment: {
      yPartyserver: '2.2.0',
      partyserver: '0.5.10',
      runtime: local ? 'local workerd' : 'Cloudflare Workers',
      browser: browser.version(),
      host,
      measuredAt: new Date().toISOString(),
    },
    runs,
  };
  await mkdir(new URL('../web/public/', import.meta.url), { recursive: true });
  const name = local ? 'baseline.json' : 'cloudflare-runs.json';
  await writeFile(new URL('../web/public/' + name, import.meta.url), `${JSON.stringify(baseline, null, 2)}\n`);
  console.log('Saved six validated browser snapshots to web/public/' + name);
} finally {
  await browser.close();
}
