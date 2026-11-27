import { chromium } from 'playwright';
import { mkdir, copyFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const origin = process.env.DEMO_ORIGIN || 'http://127.0.0.1:8793';
const evidence = resolve('evidence/demo-capture');
await mkdir(evidence, { recursive: true });
await mkdir(resolve('web/public'), { recursive: true });
const browser = await chromium.launch({
  headless: true,
  channel: 'chrome',
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 900 },
  deviceScaleFactor: 1,
  recordVideo: { dir: evidence, size: { width: 1280, height: 900 } },
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const started = Date.now();
const wait = (ms) => page.waitForTimeout(ms);
const observations = {};
try {
  await page.goto(origin, { waitUntil: 'networkidle' });
  await wait(2000);
  await page.locator('input[value="before"]').check();
  await page.locator('.experiment-desk').evaluate((element) => element.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  await wait(1000);
  await page.locator('#run-test').hover();
  await wait(400);
  await page.locator('#run-test').click();
  await page.waitForFunction(() => !document.querySelector('#run-test').disabled, { timeout: 20000 });
  assert.equal(await page.locator('#copy-trace').isDisabled(), false, 'Presence run must complete.');
  observations.presence = {
    heading: await page.locator('#result-heading').textContent(),
    detail: await page.locator('#result-detail').textContent(),
    alice: await page.locator('#alice-roster').textContent(),
    bob: await page.locator('#bob-roster').textContent(),
  };
  await page.screenshot({ path: resolve('evidence/demo-presence.png') });
  await wait(4200);

  await page.goto(`${origin}/parcel/`, { waitUntil: 'networkidle' });
  await wait(2800);
  await page.locator('input[value="plain"]').check();
  await page.locator('#approve').hover();
  await wait(500);
  await page.locator('#approve').click();
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'Workflow complete', { timeout: 20000 });
  assert.equal(await page.locator('#parcels').textContent(), '2', 'Plain retry must record two parcels.');
  observations.plain = { status: await page.locator('#status').textContent(), outcome: await page.locator('#outcome').textContent(), receipt: await page.locator('#attempt-log').textContent(), runId: new URL(page.url()).hash.slice(1) };
  await page.screenshot({ path: resolve('evidence/demo-plain.png') });
  await wait(5000);

  await page.locator('input[value="keyed"]').check();
  await wait(1500);
  await page.locator('#approve').hover();
  await wait(400);
  await page.locator('#approve').click();
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'Workflow complete' && !document.querySelector('#approve').disabled, { timeout: 20000 });
  assert.equal(await page.locator('#parcels').textContent(), '1', 'Keyed retry must record one parcel.');
  observations.keyed = { status: await page.locator('#status').textContent(), outcome: await page.locator('#outcome').textContent(), receipt: await page.locator('#attempt-log').textContent(), runId: new URL(page.url()).hash.slice(1) };
  await page.screenshot({ path: resolve('evidence/demo-keyed.png') });
  await wait(Math.max(6000, 39000 - (Date.now() - started)));
  assert.deepEqual(errors, []);
  await writeFile(resolve('evidence/demo-observations.json'), JSON.stringify({ origin, capturedAt: new Date().toISOString(), durationMs: Date.now() - started, ...observations, pageErrors: errors }, null, 2));
} finally {
  await page.close();
  const video = page.video();
  await video.saveAs(resolve('evidence/demo.webm'));
  await context.close();
  await browser.close();
}
await copyFile(resolve('evidence/demo.webm'), resolve('web/public/demo.webm'));
console.log(JSON.stringify({ video: resolve('web/public/demo.webm'), observations }, null, 2));
