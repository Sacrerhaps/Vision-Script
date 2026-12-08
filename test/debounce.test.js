import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleVision } from '../src/handlers/vision.js';
import { ContactLock, createDurableLock, createMemoryLock } from '../src/contact-lock.js';
import { ENV, incoming, mockFetch, post, sendpulseMock } from './helpers.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('memory lock: only the newest ticket per key is latest', async () => {
  const lock = createMemoryLock();
  const a = await lock.take('telegram:1');
  const b = await lock.take('telegram:1');
  const other = await lock.take('telegram:2');
  assert.equal(await lock.isLatest('telegram:1', a), false);
  assert.equal(await lock.isLatest('telegram:1', b), true);
  assert.equal(await lock.isLatest('telegram:2', other), true);
});

test('durable lock keeps one counter per contact', async () => {
  const instances = new Map();
  const namespace = {
    idFromName: (name) => name,
    get(id) {
      if (!instances.has(id)) {
        const store = new Map();
        const state = { storage: { get: async (k) => store.get(k), put: async (k, v) => { store.set(k, v); } } };
        instances.set(id, new ContactLock(state));
      }
      const instance = instances.get(id);
      return { fetch: (url) => instance.fetch(new Request(url)) };
    },
  };
  const lock = createDurableLock(namespace);
  const first = await lock.take('telegram:1');
  const second = await lock.take('telegram:1');
  assert.equal(first, 1);
  assert.equal(second, 2);
  assert.equal(await lock.isLatest('telegram:1', first), false);
  assert.equal(await lock.isLatest('telegram:1', second), true);
  assert.equal(await lock.take('telegram:2'), 1);
});

test('two overlapping runs for one contact: only the later run continues', async () => {
  const m = mockFetch(sendpulseMock([incoming('m1', { text: 'hello' })]));
  try {
    const lock = createMemoryLock();
    const deps = { lock, sleep: () => wait(20) };
    const body = { contact_id: 'c1', channel: 'telegram', debounce_ms: 50 };
    const [first, second] = await Promise.all([
      handleVision(post(body), ENV, deps),
      handleVision(post(body), ENV, deps),
    ]);
    const a = await first.json();
    const b = await second.json();
    assert.equal(a.continue, '0');
    assert.equal(b.continue, '1');
    // The superseded run must not write the variable.
    assert.equal(m.find('/setVariable').length, 1);
  } finally { m.restore(); }
});

test('a new incoming message during the wait stops the run', async () => {
  let reads = 0;
  const m = mockFetch(sendpulseMock(() => {
    reads += 1;
    return [incoming(reads === 1 ? 'm1' : 'm2', { text: 'hello' })];
  }));
  try {
    const res = await handleVision(post({ contact_id: 'c1', debounce_ms: 50 }), ENV, {
      lock: createMemoryLock(),
      sleep: () => wait(1),
    });
    assert.equal((await res.json()).continue, '0');
    assert.equal(m.find('/setVariable').length, 0);
  } finally { m.restore(); }
});

test('a single run with debounce continues', async () => {
  const m = mockFetch(sendpulseMock([incoming('m1', { text: 'hello' })]));
  try {
    const res = await handleVision(post({ contact_id: 'c1', debounce_ms: 50 }), ENV, {
      lock: createMemoryLock(),
      sleep: () => wait(1),
    });
    assert.equal((await res.json()).continue, '1');
  } finally { m.restore(); }
});

test('debounce is skipped when a message_id is given', async () => {
  const m = mockFetch(sendpulseMock([incoming('m1', { text: 'hello' })]));
  try {
    let slept = false;
    const res = await handleVision(post({ contact_id: 'c1', debounce_ms: 50, message_id: 'm1' }), ENV, {
      lock: createMemoryLock(),
      sleep: async () => { slept = true; },
    });
    assert.equal((await res.json()).continue, '1');
    assert.equal(slept, false);
  } finally { m.restore(); }
});
