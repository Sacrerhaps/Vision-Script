import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractAudio, extractPhoto, getToken, listMessages, messageText, setContactVariable,
} from '../src/lib/sendpulse.js';
import { jsonRes, mockFetch } from './helpers.js';

const creds = { id: 'test-id', secret: 'test-secret' };

test('setContactVariable posts the variables array with a bearer token', async () => {
  const m = mockFetch((call) => {
    if (call.url.endsWith('/oauth/access_token')) return jsonRes({ access_token: 'tok', expires_in: 3600 });
    if (call.url.endsWith('/telegram/contacts/setVariable')) return jsonRes({ success: true });
    return null;
  });
  try {
    await setContactVariable(creds, 'contact-1', 'image_description', 'a grey chair', 'telegram');

    const token = m.calls[0];
    assert.equal(token.url, 'https://api.sendpulse.com/oauth/access_token');
    assert.deepEqual(JSON.parse(token.body), {
      grant_type: 'client_credentials', client_id: 'test-id', client_secret: 'test-secret',
    });

    const write = m.calls[1];
    assert.equal(write.method, 'POST');
    assert.equal(write.url, 'https://api.sendpulse.com/telegram/contacts/setVariable');
    assert.equal(write.headers.Authorization, 'Bearer tok');
    assert.equal(write.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(write.body), {
      contact_id: 'contact-1',
      variables: [{ variable_name: 'image_description', variable_value: 'a grey chair' }],
    });
  } finally { m.restore(); }
});

test('the channel is part of the path', async () => {
  const m = mockFetch((call) => (call.url.endsWith('/oauth/access_token')
    ? jsonRes({ access_token: 'tok' })
    : jsonRes({ success: true })));
  try {
    await setContactVariable(creds, 'c', 'v', 'x', 'instagram');
    assert.equal(m.calls[1].url, 'https://api.sendpulse.com/instagram/contacts/setVariable');
    await assert.rejects(setContactVariable(creds, 'c', 'v', 'x', 'sms'), /Invalid channel/);
  } finally { m.restore(); }
});

test('listMessages sends contact id, size and descending order', async () => {
  const m = mockFetch((call) => (call.url.endsWith('/oauth/access_token')
    ? jsonRes({ access_token: 'tok' })
    : jsonRes({ data: [{ id: 1 }] })));
  try {
    const list = await listMessages(creds, 'contact-1', { channel: 'whatsapp', size: 8 });
    assert.deepEqual(list, [{ id: 1 }]);
    const url = new URL(m.calls[1].url);
    assert.equal(url.pathname, '/whatsapp/chats/messages');
    assert.equal(url.searchParams.get('contact_id'), 'contact-1');
    assert.equal(url.searchParams.get('size'), '8');
    assert.equal(url.searchParams.get('order'), 'desc');
  } finally { m.restore(); }
});

test('the token is cached between calls', async () => {
  const m = mockFetch((call) => (call.url.endsWith('/oauth/access_token')
    ? jsonRes({ access_token: 'tok', expires_in: 3600 })
    : jsonRes({ data: [] })));
  try {
    await listMessages(creds, 'c', {});
    await listMessages(creds, 'c', {});
    assert.equal(m.find('/oauth/access_token').length, 1);
  } finally { m.restore(); }
});

test('parallel callers share one token request', async () => {
  const m = mockFetch(() => jsonRes({ access_token: 'tok', expires_in: 3600 }));
  try {
    const [a, b] = await Promise.all([getToken(creds), getToken(creds)]);
    assert.equal(a, b);
    assert.equal(m.calls.length, 1);
  } finally { m.restore(); }
});

test('a 401 drops the cached token and retries once', async () => {
  let tokens = 0;
  let attempts = 0;
  const m = mockFetch((call) => {
    if (call.url.endsWith('/oauth/access_token')) { tokens += 1; return jsonRes({ access_token: `tok${tokens}` }); }
    attempts += 1;
    return attempts === 1 ? jsonRes({}, 401) : jsonRes({ data: [{ id: 'ok' }] });
  });
  try {
    const list = await listMessages(creds, 'c', {});
    assert.deepEqual(list, [{ id: 'ok' }]);
    assert.equal(tokens, 2);
    assert.equal(m.calls.at(-1).headers.Authorization, 'Bearer tok2');
  } finally { m.restore(); }
});

test('a failed token request raises without leaking the secret', async () => {
  const m = mockFetch(() => jsonRes({ error: 'bad' }, 400));
  try {
    await assert.rejects(getToken(creds), (err) => /token request failed/.test(err.message) && !err.message.includes('test-secret'));
  } finally { m.restore(); }
});

test('extractPhoto picks the largest Telegram size', () => {
  const photo = extractPhoto({ data: { photo: [{ file_id: 'small', file_size: 10 }, { file_id: 'big', file_size: 900 }] } });
  assert.deepEqual(photo, { kind: 'telegram_file_id', fileId: 'big' });
});

test('extractPhoto accepts image attachments but not other attachment types', () => {
  assert.deepEqual(
    extractPhoto({ data: { attachments: [{ type: 'image', payload: { url: 'https://x.example/a.jpg' } }] } }),
    { kind: 'direct_url', url: 'https://x.example/a.jpg' },
  );
  assert.equal(extractPhoto({ data: { attachments: [{ type: 'fallback', payload: { url: 'https://x.example/a' } }] } }), null);
  assert.equal(extractPhoto({ data: { text: 'hello' } }), null);
});

test('extractAudio handles Telegram voice, attachments and WhatsApp audio', () => {
  assert.deepEqual(extractAudio({ data: { voice: { file_id: 'v1' } } }), { kind: 'telegram_file_id', fileId: 'v1' });
  assert.deepEqual(
    extractAudio({ data: { attachments: [{ type: 'audio', payload: { url: 'https://x.example/a.mp4' } }] } }),
    { kind: 'direct_url', url: 'https://x.example/a.mp4' },
  );
  assert.deepEqual(extractAudio({ data: { audio: { link: 'https://x.example/a.ogg' } } }), { kind: 'direct_url', url: 'https://x.example/a.ogg' });
  assert.equal(extractAudio({ data: { text: 'hello' } }), null);
});

test('messageText reads the text from the known locations', () => {
  assert.equal(messageText({ data: { text: 'one' } }), 'one');
  assert.equal(messageText({ data: { text: { body: 'two' } } }), 'two');
  assert.equal(messageText({ data: { caption: 'three' } }), 'three');
  assert.equal(messageText({ data: {} }), '');
});
