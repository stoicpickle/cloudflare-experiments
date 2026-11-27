import { runExperiment } from '../src/experiment.js';

const $ = (id) => document.getElementById(id);
const elements = {
  run: $('run-test'), copy: $('copy-trace'), origin: $('run-origin'), label: $('run-label'), dot: $('origin-dot'),
  phase: $('phase-label'), elapsed: $('elapsed'), progress: document.querySelector('[role="progressbar"]'),
  fill: $('progress-fill'), result: document.querySelector('.result-row'), symbol: $('result-symbol'),
  kicker: $('result-kicker'), heading: $('result-heading'), detail: $('result-detail'),
  error: $('error-message'), copyStatus: $('copy-status'), log: $('event-log'),
};
const phases = {
  'connecting-alice': 'Connecting Alice', 'announcing-alice': 'Alice announces presence',
  'connecting-bob': 'Bob joins the room', observing: 'Watching the quiet window',
  'changing-presence': 'Alice changes her activity', 'checking-recovery': 'Checking Bob’s next update',
  complete: 'Quiet window captured', error: 'Run stopped', aborted: 'Run stopped',
};
const terminal = new Set(['complete', 'error', 'aborted']);
let current = null;
let source = { kind: 'empty', label: '' };
let baseline = null;
let environment = null;
let busy = false;
let controller = null;
let lastLog = '';
let idleFallback = null;
const order = () => document.querySelector('input[name="order"]:checked').value;

// Shared traces contain data only. Bounded decoding and reconstruction keep URL
// content out of HTML, event handlers, network targets, and object prototypes.
function checkedSnapshot(value) {
  if (!value || typeof value !== 'object' || !['before', 'after'].includes(value.order)) throw new Error('Invalid experiment order.');
  if (!Object.hasOwn(phases, value.phase)) throw new Error('Unknown experiment phase.');
  const number = (v, max) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;
  if (!number(value.elapsedMs, 120000) || !number(value.windowMs, 60000) || value.windowMs < 50) throw new Error('Invalid observation timing.');
  const nullableBoolean = (v) => v === null || typeof v === 'boolean';
  if (!nullableBoolean(value.idleSeen) || !nullableBoolean(value.afterChangeSeen)) throw new Error('Invalid experiment result.');
  if (value.firstSeenMs !== null && !number(value.firstSeenMs, 120000)) throw new Error('Invalid first-seen timing.');
  const view = (v) => {
    if (!v || typeof v.connected !== 'boolean' || typeof v.note !== 'string' || v.note.length > 2000 || !Array.isArray(v.roster) || v.roster.length > 20 || v.roster.some((n) => typeof n !== 'string' || n.length > 80)) throw new Error('Invalid client view.');
    return { connected: v.connected, note: v.note, roster: [...new Set(v.roster)] };
  };
  if (!Array.isArray(value.events) || value.events.length > 150) throw new Error('Invalid room log.');
  const events = value.events.map((event) => {
    if (!event || !number(event.t, 120000) || typeof event.text !== 'string' || event.text.length > 1500) throw new Error('Invalid room event.');
    return { t: event.t, text: event.text };
  });
  if (typeof value.room !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(value.room)) throw new Error('Invalid room identifier.');
  const snapshot = {
    order: value.order, phase: value.phase, elapsedMs: value.elapsedMs, windowMs: value.windowMs,
    alice: view(value.alice), bob: view(value.bob), firstSeenMs: value.firstSeenMs,
    idleSeen: value.idleSeen, afterChangeSeen: value.afterChangeSeen, events, room: value.room,
  };
  if (value.idleViews) snapshot.idleViews = { alice: view(value.idleViews.alice), bob: view(value.idleViews.bob) };
  if (value.phase === 'complete' && !snapshot.idleViews) throw new Error('The trace is missing its quiet-window client views.');
  if (typeof value.error === 'string') snapshot.error = value.error.slice(0, 1500);
  return snapshot;
}

function encodeTrace(snapshot) {
  const data = JSON.stringify({ v: 1, snapshot: checkedSnapshot(snapshot), environment: describeEnvironment(environment).slice(0, 4000) });
  const bytes = new TextEncoder().encode(data);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const encoded = btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  if (encoded.length > 48000) throw new Error('This run is too large to share as a link.');
  return `#trace=${encoded}`;
}

function decodeTrace(hash) {
  if (!hash.startsWith('#trace=')) return null;
  const encoded = hash.slice(7);
  if (!encoded || encoded.length > 48000 || !/^[a-zA-Z0-9_-]+$/.test(encoded)) throw new Error('The shared trace is not a valid run link.');
  const bytes = Uint8Array.from(atob(encoded.replaceAll('-', '+').replaceAll('_', '/')), (character) => character.charCodeAt(0));
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (value.v !== 1 || value.snapshot?.phase !== 'complete') throw new Error('This link does not contain a completed version 1 trace.');
  if (value.environment !== undefined && (typeof value.environment !== 'string' || value.environment.length > 4000)) throw new Error('Invalid trace environment.');
  return { snapshot: checkedSnapshot(value.snapshot), environment: value.environment || '' };
}

function crew(name) {
  const person = document.createElement('div');
  person.className = 'crew';
  person.dataset.name = name;
  const avatar = document.createElement('span');
  avatar.className = 'crew-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  const mark = document.createElement('i');
  mark.className = 'person-mark';
  avatar.append(mark);
  const label = document.createElement('span');
  label.className = 'crew-name';
  label.textContent = name;
  const state = document.createElement('span');
  state.className = 'crew-state';
  person.append(avatar, label, state);
  return person;
}

function renderView(name, view, frozen) {
  const container = $(`${name}-roster`);
  const roster = view.roster;
  // Keep each person's place and DOM identity while observations change.
  // An outlined mark is an explicitly absent observation, never a roster entry.
  const names = ['Alice', 'Bob', ...roster.filter((person) => !['Alice', 'Bob'].includes(person))];
  const existing = new Map([...container.querySelectorAll('.crew')].map((person) => [person.dataset.name, person]));
  if (!existing.size) container.replaceChildren();
  for (const [personName, person] of existing) {
    if (!names.includes(personName)) person.remove();
  }
  for (const personName of names) {
    const person = existing.get(personName) || crew(personName);
    if (!person.isConnected) container.append(person);
    const visible = roster.includes(personName);
    person.classList.toggle('missing', !visible);
    person.querySelector('.crew-state').textContent = visible ? 'Visible' : view.connected || frozen ? 'Not visible' : 'Waiting';
  }
  const status = $(`${name}-status`);
  status.textContent = frozen ? 'Captured' : view.connected ? 'Connected' : 'Not connected';
  status.title = frozen ? 'Roster captured at the end of the quiet window' : '';
  status.classList.toggle('connected', !frozen && view.connected);
  $(`${name}-count`).textContent = `${roster.length} visible`;
  $(`${name}-note`).textContent = view.note ? `Shared note: “${view.note}”` : 'Shared note not received yet.';
}

function renderLog(events) {
  const signature = JSON.stringify(events);
  if (lastLog === signature) return;
  lastLog = signature;
  elements.log.replaceChildren();
  for (const event of events) {
    const row = document.createElement('li');
    const time = document.createElement('time');
    time.textContent = `+${(event.t / 1000).toFixed(2)}s`;
    const text = document.createElement('span');
    text.textContent = event.text;
    row.append(time, text);
    elements.log.append(row);
  }
  $('event-count').textContent = `${events.length} event${events.length === 1 ? '' : 's'}`;
}

function render(snapshot) {
  current = snapshot;
  const finished = terminal.has(snapshot.phase);
  const hasIdle = typeof snapshot.idleSeen === 'boolean';
  if (hasIdle && !idleFallback) idleFallback = { alice: structuredClone(snapshot.alice), bob: structuredClone(snapshot.bob) };
  const frozen = snapshot.phase === 'complete' && Boolean(snapshot.idleViews || idleFallback);
  const views = frozen ? snapshot.idleViews || idleFallback : snapshot;
  if (frozen && !snapshot.idleViews) current = { ...snapshot, idleViews: views };
  renderView('alice', views.alice, frozen);
  renderView('bob', views.bob, frozen);
  elements.origin.textContent = source.kind === 'live' ? finished ? 'Live run captured' : 'Live experiment' : source.kind === 'shared' ? 'Shared captured trace' : 'Recorded baseline';
  elements.label.textContent = source.kind === 'live' ? finished ? 'Sockets closed after measurement' : 'Real room · two independent clients' : source.kind === 'shared' ? 'Captured data · no connection opened' : source.label || 'Measured run · no connection opened';
  elements.dot.classList.toggle('live', source.kind === 'live' && !finished);
  elements.phase.textContent = phases[snapshot.phase];
  const seconds = snapshot.windowMs / 1000;
  const duration = seconds === 5 ? 'five' : seconds === 40 ? 'forty' : String(seconds);
  $('window-premise').textContent = `A ${duration}-second quiet window.`;
  $('window-method').textContent = `We watch Bob’s roster for ${duration} seconds while Alice stays idle. Then Alice sends a fresh update so we can check that Bob still receives it.`;
  elements.elapsed.replaceChildren(document.createTextNode((snapshot.elapsedMs / 1000).toFixed(1)), Object.assign(document.createElement('span'), { textContent: 's' }));
  elements.progress.setAttribute('aria-valuemax', String(snapshot.windowMs));
  elements.progress.setAttribute('aria-valuenow', String(Math.min(snapshot.elapsedMs, snapshot.windowMs)));
  elements.fill.style.inlineSize = `${Math.min(100, snapshot.elapsedMs / snapshot.windowMs * 100)}%`;
  elements.copy.disabled = snapshot.phase !== 'complete';
  $('room-id').textContent = `Room ${snapshot.room}`;
  elements.error.hidden = !snapshot.error;
  elements.error.textContent = snapshot.error ? `${snapshot.error} Run the test again to open a fresh room.` : '';
  elements.result.dataset.outcome = hasIdle ? snapshot.idleSeen ? 'seen' : 'missed' : 'pending';
  elements.kicker.textContent = hasIdle ? `${snapshot.order === 'before' ? 'Announced before Bob joined' : 'Announced after Bob joined'} · ${(snapshot.windowMs / 1000).toFixed(0)}-second quiet window` : 'Observation in progress';
  elements.symbol.textContent = hasIdle ? snapshot.idleSeen ? '✓' : '!' : '·';
  if (hasIdle) {
    const success = snapshot.order === 'before' ? 'Bob could see his waiting teammate.' : 'Bob saw Alice when she announced herself.';
    elements.heading.textContent = snapshot.idleSeen ? success : 'Alice was in the room, but Bob couldn’t see her name.';
    const first = snapshot.firstSeenMs === 0 ? 'Her name was already visible when the shared note loaded.' : snapshot.firstSeenMs === null ? '' : `Her name appeared ${snapshot.firstSeenMs} ms after the shared note loaded.`;
    const recovery = snapshot.afterChangeSeen === true ? ' A fresh activity update reached Bob on the same connection.' : snapshot.afterChangeSeen === false ? ' A fresh activity update also failed to reach Bob within two seconds.' : ' Checking whether a fresh activity update reaches Bob…';
    elements.detail.textContent = (snapshot.idleSeen ? first : 'Her name was missing for the whole observation window.') + recovery;
    if (source.kind === 'baseline') {
      const peers = baseline.runs.filter(run => run.order === snapshot.order);
      const seen = peers.filter(run => run.idleSeen).length;
      elements.detail.textContent += ` Alice was visible during the idle window in ${seen} of ${peers.length} recorded trials with this order.`;
    }
  } else if (snapshot.error) {
    elements.kicker.textContent = 'Incomplete measurement';
    elements.heading.textContent = 'This run could not finish.';
    elements.detail.textContent = 'No quiet-window conclusion was recorded. Start a new run to try again.';
  } else {
    elements.heading.textContent = snapshot.phase === 'observing' ? 'Watching without moving Alice.' : 'Bringing both clients into the room.';
    elements.detail.textContent = snapshot.order === 'before' ? 'Alice announces before Bob joins. We’re checking whether that existing presence reaches him.' : 'Alice announces after Bob joins. Both clients are already listening when she appears.';
  }
  renderLog(snapshot.events);
}

function setBusy(value) {
  busy = value;
  elements.run.disabled = value;
  elements.run.querySelector('span').textContent = value ? 'Running live test…' : current ? 'Run live test again' : 'Run live test';
  document.querySelectorAll('input[name="order"]').forEach((input) => { input.disabled = value; });
  document.querySelector('.experiment-desk').setAttribute('aria-busy', String(value));
}

function showBaseline() {
  const matching = baseline?.runs.find((run) => run.order === order());
  if (!matching) return false;
  idleFallback = null;
  source = { kind: 'baseline', label: baseline.label };
  setEnvironment(baseline.environment);
  render(matching);
  return true;
}

function describeEnvironment(value) {
  return typeof value === 'string' ? value : value && typeof value === 'object'
    ? Object.entries(value).map(([key, item]) => `${key}: ${typeof item === 'object' ? JSON.stringify(item) : item}`).join(' · ') : '';
}

function setEnvironment(value) {
  environment = value;
  const text = describeEnvironment(value);
  $('environment').textContent = text ? `Recorded environment — ${text}` : 'Each live run uses the versions bundled with this deployment. Check the project lockfile for exact package versions.';
}

elements.run.addEventListener('click', async () => {
  if (busy) return;
  idleFallback = null;
  source = { kind: 'live' };
  setEnvironment(null);
  elements.copyStatus.textContent = '';
  elements.error.hidden = true;
  controller = new AbortController();
  setBusy(true);
  try {
    const info = await fetch('/api/version', {cache: 'no-store', signal: controller.signal});
    if (!info.ok) throw new Error('Could not read this Worker’s package versions.');
    const versions = await info.json();
    setEnvironment({ yPartyserver: versions.yPartyserver, partyserver: versions.partyserver,
      host: location.origin, measuredAt: new Date().toISOString() });
    const snapshot = await runExperiment({ host: location.origin, order: order(), windowMs: 5000, onUpdate: render, signal: controller.signal });
    render(snapshot);
  } catch (error) {
    elements.error.textContent = `${error instanceof Error ? error.message : String(error)} Run the test again to try a fresh room.`;
    elements.error.hidden = false;
    elements.origin.textContent = 'Live run stopped';
    elements.dot.classList.remove('live');
    elements.phase.textContent = 'Run stopped';
    elements.copy.disabled = true;
  } finally {
    setBusy(false);
    controller = null;
  }
});

elements.copy.addEventListener('click', async () => {
  if (!current || current.phase !== 'complete') return;
  try {
    const url = new URL(location.href);
    url.hash = encodeTrace(current);
    await navigator.clipboard.writeText(url.href);
    elements.copyStatus.textContent = 'Run link copied. It opens this captured trace without running a new test.';
  } catch (error) {
    elements.copyStatus.textContent = error instanceof Error ? `Could not copy: ${error.message}` : 'Could not copy this run link.';
  }
});

document.querySelectorAll('input[name="order"]').forEach((input) => input.addEventListener('change', () => {
  if (busy) return;
  elements.copyStatus.textContent = '';
  showBaseline();
}));

function loadHash() {
  if (busy) return false;
  try {
    const trace = decodeTrace(location.hash);
    if (!trace) return false;
    const { snapshot } = trace;
    idleFallback = null;
    source = { kind: 'shared' };
    document.querySelector(`input[value="${snapshot.order}"]`).checked = true;
    setEnvironment(trace.environment);
    render(snapshot);
    return true;
  } catch (error) {
    elements.error.hidden = false;
    elements.error.textContent = `${error.message} Start a live test to capture a new measurement.`;
    return false;
  }
}
window.addEventListener('hashchange', loadHash);
window.addEventListener('pagehide', () => controller?.abort());

async function initialize() {
  const shared = loadHash();
  try {
    const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
    const response = await fetch(isLocal ? '/baseline.json' : '/cloudflare-runs.json', { cache: 'no-store' });
    if (!response.ok) throw new Error('No recorded baseline available.');
    const data = await response.json();
    if (!data || !Array.isArray(data.runs) || data.runs.length > 10) throw new Error('Invalid baseline.');
    baseline = { runs: data.runs.map(checkedSnapshot), label: typeof data.label === 'string' ? data.label.slice(0, 200) : 'Measured reference run' };
    baseline.environment = data.environment;
    if (!shared && !busy && !current) showBaseline();
  } catch {
    if (!shared) setEnvironment(null);
    if (!current && !busy) {
      elements.origin.textContent = 'Ready for a live test';
      elements.label.textContent = 'No recorded baseline available';
      elements.phase.textContent = 'No room opened';
      elements.kicker.textContent = 'Ready to measure';
      elements.heading.textContent = 'See what a late arrival actually sees.';
      elements.detail.textContent = 'Run the test to open two independent clients and observe their real rosters.';
    }
  }
}
initialize();
