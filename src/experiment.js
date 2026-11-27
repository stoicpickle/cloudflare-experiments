import * as Y from 'yjs';
import YProvider from 'y-partyserver/provider';
import * as decoding from 'lib0/decoding';

const NOTE = 'Radio checked — Alice';
const PARTY = 'presence-room';
const now = () => performance.now();

function endpoint(host) {
  if (typeof host !== 'string' || !host.trim()) throw new Error('A host is required');
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:|$)/i.test(host);
  const url = new URL(/^[a-z]+:\/\//i.test(host) ? host : `${local ? 'http' : 'https'}://${host}`);
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) {
    throw new Error('Host must use HTTP or WebSocket protocol');
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Host must contain only the origin; the room path is added by YProvider');
  }
  return { host: url.host, protocol: ['https:', 'wss:'].includes(url.protocol) ? 'wss' : 'ws' };
}

/**
 * Run one pair of independent Y.Doc clients over real WebSockets.
 *
 * elapsedMs and firstSeenMs use Bob's first document sync as their origin;
 * events[].t uses the start of this invocation. Roster entries require a named
 * user. afterChangeSeen requires the changed Alice revision, not her old state.
 * Client views are frozen before cleanup, so connected describes the measured
 * connection, while connectionsClosed confirms cleanup. idleViews freezes the
 * end of the idle window, before the active change. Failures and aborts return a serializable
 * snapshot with phase 'error' / 'aborted' and an error message.
 */
export async function runExperiment({
  host,
  order,
  windowMs = 5000,
  onUpdate = () => {},
  WebSocketPolyfill,
  signal,
  room = `run-${crypto.randomUUID()}`,
} = {}) {
  if (!['before', 'after'].includes(order)) throw new Error('Order must be before or after');
  if (!Number.isFinite(windowMs) || windowMs < 50 || windowMs > 60000) {
    throw new Error('Observation window must be between 50 and 60000 milliseconds');
  }
  if (typeof room !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(room)) {
    throw new Error('Room must contain letters, numbers, underscores, or hyphens');
  }
  const target = endpoint(host);
  const started = now();
  let bobSyncedAt = null;
  let idleEndedAt = null;
  let closing = false;
  let fatal = null;
  let phase = 'connecting-alice';
  let firstSeenMs = null;
  let idleSeen = null;
  let afterChangeSeen = null;
  let error = null;
  let finalViews = null;
  let idleViews = null;
  let connectionsClosed = false;
  const clients = [];
  const events = [];
  const clientView = (client) => ({
    connected: Boolean(client?.provider.wsconnected) && !closing,
    note: client?.doc.getText('note').toString() ?? '',
    roster: client ? [...new Set([...client.provider.awareness.getStates().values()]
      .map((state) => state?.user?.name)
      .filter((name) => typeof name === 'string' && name.trim()))].sort() : [],
  });
  const aliceStateInBob = () => clients[1]?.provider.awareness.getStates().get(clients[0]?.doc.clientID);
  const measure = () => {
    if (bobSyncedAt !== null && firstSeenMs === null && aliceStateInBob()?.user?.name === 'Alice') {
      firstSeenMs = Math.max(0, Math.round(now() - bobSyncedAt));
      events.push({ t: Math.round(now() - started), text: `Bob first saw Alice (${firstSeenMs} ms after document sync).` });
    }
  };
  const snapshot = () => ({
    order, phase,
    elapsedMs: bobSyncedAt === null ? 0 : Math.max(0, Math.round((idleEndedAt ?? now()) - bobSyncedAt)),
    windowMs, room,
    alice: finalViews?.alice ?? clientView(clients[0]),
    bob: finalViews?.bob ?? clientView(clients[1]),
    firstSeenMs, idleSeen, afterChangeSeen,
    idleViews, connectionsClosed,
    events: events.map((event) => ({ ...event })),
    ...(error ? { error } : {}),
  });
  const emit = () => {
    measure();
    onUpdate(snapshot());
  };
  const log = (text) => {
    events.push({ t: Math.round(now() - started), text });
    emit();
  };
  const check = () => {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('Experiment aborted', 'AbortError');
    if (fatal) throw fatal;
  };
  const until = async (predicate, label, timeoutMs = 8000) => {
    const deadline = now() + timeoutMs;
    while (!predicate()) {
      check();
      if (now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    check();
  };
  const makeClient = (name) => {
    const doc = new Y.Doc();
    const provider = new YProvider(target.host, room, doc, {
      party: PARTY,
      protocol: target.protocol,
      disableBc: true,
      connect: false,
      resyncInterval: -1,
      ...(WebSocketPolyfill ? { WebSocketPolyfill } : {}),
    });
    // Preserve the provider's default {} awareness lifecycle; filter only the
    // rendered roster so an unnamed state is not counted as a person.
    const client = { name, doc, provider, serverDoc: new Y.Doc(), receipts: new Map(), sockets: new Set(), cleanups: [] };
    const inspect = (event) => {
      if (closing || typeof event.data === 'string') return;
      try {
        const bytes = event.data instanceof ArrayBuffer ? new Uint8Array(event.data)
          : ArrayBuffer.isView(event.data) ? new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength) : null;
        if (!bytes) return;
        const frame = decoding.createDecoder(bytes);
        const type = decoding.readVarUint(frame);
        if (type === 1) {
          const awareness = decoding.createDecoder(decoding.readVarUint8Array(frame));
          const count = decoding.readVarUint(awareness);
          for (let i = 0; i < count; i++) {
            const id = decoding.readVarUint(awareness);
            const clock = decoding.readVarUint(awareness);
            const state = JSON.parse(decoding.readVarString(awareness));
            client.receipts.set(id, { clock, state });
          }
        } else if (type === 0) {
          const syncType = decoding.readVarUint(frame);
          if (syncType === 1 || syncType === 2) Y.applyUpdate(client.serverDoc, decoding.readVarUint8Array(frame));
        }
      } catch (cause) {
        fatal = new Error(`Could not inspect server acknowledgement: ${cause.message}`);
      }
    };
    const attach = () => {
      const socket = provider.ws;
      if (!socket || client.sockets.has(socket)) return;
      client.sockets.add(socket);
      socket.addEventListener('message', inspect);
      client.cleanups.push(() => socket.removeEventListener('message', inspect));
    };
    provider.on('status', ({ status }) => {
      attach();
      // Prevent automatic reconnects: a dropped connection invalidates this run.
      if (status === 'connected') provider.shouldConnect = false;
      if (!closing) emit();
    });
    provider.on('connection-close', (event) => {
      provider.shouldConnect = false;
      if (!closing) fatal = new Error(`${name}'s socket closed (code ${event.code}${event.reason ? `, ${event.reason}` : ''}); this run does not reconnect`);
    });
    provider.on('connection-error', () => {
      provider.shouldConnect = false;
      if (!closing) fatal = new Error(`${name}'s WebSocket connection failed`);
    });
    provider.on('sync', (synced) => {
      if (synced && name === 'Bob' && bobSyncedAt === null) {
        bobSyncedAt = now();
        // The awareness snapshot may have arrived before the document sync.
        if (aliceStateInBob()?.user?.name === 'Alice') {
          firstSeenMs = 0;
          events.push({ t: Math.round(now() - started), text: 'Bob already had Alice awareness at document sync (0 ms).' });
        }
        log('Bob document synced; awareness observation clock started.');
      } else if (!closing) emit();
    });
    provider.awareness.on('change', () => { if (!closing) emit(); });
    doc.on('update', () => { if (!closing) emit(); });
    clients.push(client);
    return client;
  };
  const announceAlice = async (alice, revision = 0) => {
    alice.provider.awareness.setLocalState({ user: { name: 'Alice' }, activity: revision ? 'transmitting' : 'listening', revision });
    const publishedClock = alice.provider.awareness.meta.get(alice.doc.clientID).clock;
    await until(() => {
      const receipt = alice.receipts.get(alice.doc.clientID);
      return receipt?.clock === publishedClock && receipt.state?.user?.name === 'Alice' && receipt.state?.revision === revision;
    }, `server echo of Alice's ${revision ? 'changed' : 'initial'} awareness`, 4000);
    log(`Server acknowledged Alice's ${revision ? 'changed' : 'initial'} awareness (client ${alice.doc.clientID}, clock ${publishedClock}).`);
  };
  let ticker;
  try {
    check();
    ticker = setInterval(emit, 100);
    log('Opening Alice first, with cross-tab BroadcastChannel disabled.');
    const alice = makeClient('Alice');
    await alice.provider.connect();
    await until(() => alice.provider.synced, "Alice's document sync");
    log('Alice connected and document synced.');
    alice.doc.transact(() => {
      const note = alice.doc.getText('note');
      note.delete(0, note.length);
      note.insert(0, NOTE);
    });
    await until(() => alice.serverDoc.getText('note').toString() === NOTE, "server's echo of the shared note", 4000);
    log('Server acknowledged the shared note before Bob joins.');
    if (order === 'before') {
      phase = 'announcing-alice';
      await announceAlice(alice);
    }
    phase = 'connecting-bob';
    log('Opening Bob second.');
    const bob = makeClient('Bob');
    await bob.provider.connect();
    await until(() => bob.provider.wsconnected, "Bob's connection");
    bob.provider.awareness.setLocalState({ user: { name: 'Bob' }, activity: 'listening', revision: 0 });
    await until(() => bob.provider.synced && bob.doc.getText('note').toString() === NOTE, "Bob's document sync and shared note");
    log('Bob received the shared note independently of awareness.');
    if (order === 'after') {
      phase = 'announcing-alice';
      await announceAlice(alice);
    }
    phase = 'observing';
    log(`Observing until ${windowMs} ms after Bob's document sync without another Alice presence change.`);
    await until(() => now() - bobSyncedAt >= windowMs, 'the idle observation window', windowMs + 1000);
    idleEndedAt = now();
    measure();
    idleSeen = firstSeenMs !== null && firstSeenMs <= windowMs;
    idleViews = { alice: clientView(alice), bob: clientView(bob) };
    log(idleSeen ? 'Alice was visible to Bob by the end of the idle window.' : 'Alice remained absent from Bob’s roster throughout the idle window.');
    phase = 'changing-presence';
    log('Changing Alice activity from listening to transmitting on the same socket.');
    await announceAlice(alice, 1);
    phase = 'checking-recovery';
    const recoveryDeadline = now() + 2000;
    await until(() => aliceStateInBob()?.revision === 1 || now() >= recoveryDeadline, "Bob's changed presence", 2500);
    afterChangeSeen = aliceStateInBob()?.user?.name === 'Alice' && aliceStateInBob()?.revision === 1;
    log(afterChangeSeen ? 'Bob received Alice’s actual presence change without reconnecting.' : 'Bob did not receive Alice’s changed presence within 2 seconds.');
    phase = 'complete';
  } catch (cause) {
    phase = signal?.aborted ? 'aborted' : 'error';
    error = cause instanceof Error ? cause.message : String(cause);
    events.push({ t: Math.round(now() - started), text: `${phase === 'aborted' ? 'Aborted' : 'Stopped'}: ${error}` });
  } finally {
    if (ticker) clearInterval(ticker);
    finalViews = {
      alice: clientView(clients[0]),
      bob: clientView(clients[1]),
    };
    closing = true;
    for (const client of clients) {
      for (const cleanup of client.cleanups) cleanup();
      // An explicit normal-close code also avoids the empty-close-frame edge
      // case in Node's native WebSocket against the local workerd proxy.
      if (client.provider.ws?.readyState === 1) client.provider.ws.close(1000, 'Experiment complete');
      client.provider.destroy();
      client.provider.awareness.destroy();
    }
    // Wait briefly for the WebSocket closing handshake; there are no reconnects.
    const deadline = now() + 500;
    while (clients.some((client) => [...client.sockets].some((socket) => socket.readyState !== 3)) && now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    connectionsClosed = clients.every((client) => [...client.sockets].every((socket) => socket.readyState === 3));
    // Take the final snapshot before destroying documents; destroy does not
    // mutate the observed CRDT content but does release its listeners.
    const result = snapshot();
    for (const client of clients) {
      client.serverDoc.destroy();
      client.doc.destroy();
    }
    onUpdate(result);
    return result;
  }
}
