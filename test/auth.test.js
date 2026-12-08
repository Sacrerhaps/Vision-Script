import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { handleVision } from '../src/handlers/vision.js';
import { handleCatalog } from '../src/handlers/catalog.js';
import { ENV, SECRET, mockFetch, post } from './helpers.js';

function noNetwork() {
  return mockFetch(() => { throw new Error('network must not be used'); });
}

test('wrong secret gets 401 and no outbound call', async () => {
  const m = noNetwork();
  try {
    const res = await handleVision(post({ contact_id: 'c1' }, 'wrong'), ENV);
    assert.equal(res.status, 401);
    assert.equal(m.calls.length, 0);
  } finally { m.restore(); }
});

test('missing secret header gets 401', async () => {
  const m = noNetwork();
  try {
    const res = await handleVision(post({ contact_id: 'c1' }, null), ENV);
    assert.equal(res.status, 401);
  } finally { m.restore(); }
});

test('a secret that is a prefix of the real one is rejected', async () => {
  const res = await handleVision(post({ contact_id: 'c1' }, SECRET.slice(0, -1)), ENV);
  assert.equal(res.status, 401);
});

test('catalog endpoint uses the same secret check', async () => {
  const res = await handleCatalog(post({ category: 'chairs' }, 'wrong'), ENV);
  assert.equal(res.status, 401);
});

test('unset BRIDGE_SECRET returns 500 instead of accepting any request', async () => {
  const res = await handleVision(post({ contact_id: 'c1' }, 'anything'), { ...ENV, BRIDGE_SECRET: '' });
  assert.equal(res.status, 500);
});

test('GET is rejected with 405', async () => {
  const res = await handleVision(new Request('https://worker.test/api/vision'), ENV);
  assert.equal(res.status, 405);
});

test('valid secret without contact_id gets 400', async () => {
  const res = await handleVision(post({}), ENV);
  assert.equal(res.status, 400);
});

test('unknown channel and unknown site get 400', async () => {
  assert.equal((await handleVision(post({ contact_id: 'c1', channel: 'sms' }), ENV)).status, 400);
  assert.equal((await handleVision(post({ contact_id: 'c1', site: 'nope' }), ENV)).status, 400);
});

test('worker routes /healthz without a secret and returns 404 for other paths', async () => {
  const health = await worker.fetch(new Request('https://worker.test/healthz'), ENV);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).service, 'vision-script');

  const missing = await worker.fetch(new Request('https://worker.test/api/other'), ENV);
  assert.equal(missing.status, 404);

  const guarded = await worker.fetch(post({ contact_id: 'c1' }, 'wrong'), ENV);
  assert.equal(guarded.status, 401);
});
