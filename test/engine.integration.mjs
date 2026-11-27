import assert from 'node:assert/strict';
import { runExperiment } from '../src/experiment.js';

const host = process.argv[2] ?? 'http://127.0.0.1:8793';
const windowMs = Number(process.argv[3] ?? 1000);
const results = [];
for (const order of ['before', 'after']) {
  const result = await runExperiment({ host, order, windowMs });
  assert.equal(result.phase, 'complete', result.error);
  assert.equal(result.alice.note, 'Radio checked — Alice');
  assert.equal(result.bob.note, 'Radio checked — Alice');
  assert.equal(result.idleViews.alice.connected, true);
  assert.equal(result.idleViews.bob.connected, true);
  assert.equal(typeof result.idleSeen, 'boolean');
  assert.equal(typeof result.afterChangeSeen, 'boolean');
  assert.ok(result.alice.roster.every((name) => ['Alice', 'Bob'].includes(name)));
  assert.ok(result.bob.roster.every((name) => ['Alice', 'Bob'].includes(name)));
  assert.ok(result.events.findIndex(({ text }) => text.startsWith('Server acknowledged the shared note'))
    < result.events.findIndex(({ text }) => text.startsWith('Opening Bob')));
  assert.equal(result.connectionsClosed, true, 'Server must acknowledge the close handshake');
  results.push({ order, room: result.room, firstSeenMs: result.firstSeenMs, idleSeen: result.idleSeen, afterChangeSeen: result.afterChangeSeen, connectionsClosed: result.connectionsClosed });
}
const controller = new AbortController();
const abortedRun = runExperiment({ host, order: 'before', windowMs: 1000, signal: controller.signal });
setTimeout(() => controller.abort(), 250);
const aborted = await abortedRun;
assert.equal(aborted.phase, 'aborted');
assert.equal(aborted.connectionsClosed, true);
assert.equal(aborted.afterChangeSeen, null);
assert.ok(results[0].room !== results[1].room);
console.log(JSON.stringify({ windowMs, results, abort: { phase: aborted.phase, connectionsClosed: aborted.connectionsClosed } }, null, 2));
