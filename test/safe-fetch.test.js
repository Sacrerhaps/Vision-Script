import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkUrl, downloadImage, downloadAudio } from '../src/lib/safe-fetch.js';
import { mockFetch, JPEG_BYTES } from './helpers.js';

test('checkUrl blocks private, loopback and link-local addresses', () => {
  const blocked = [
    'https://127.0.0.1/a.jpg',
    'https://localhost/a.jpg',
    'https://10.0.0.5/a.jpg',
    'https://192.168.1.10/a.jpg',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/a.jpg',
    'https://internal.service.local/a.jpg',
  ];
  for (const url of blocked) assert.equal(checkUrl(url).ok, false, url);
});

test('checkUrl blocks plain http, odd schemes and unparseable input', () => {
  assert.equal(checkUrl('http://scontent.cdninstagram.com/a.jpg').ok, false);
  assert.equal(checkUrl('file:///etc/passwd').ok, false);
  assert.equal(checkUrl('not a url').ok, false);
});

test('checkUrl blocks look-alike hosts', () => {
  assert.equal(checkUrl('https://login.sendpulse.com.attacker.net/a.jpg').ok, false);
  assert.equal(checkUrl('https://evilcdninstagram.com/a.jpg').ok, false);
  assert.equal(checkUrl('https://attacker.net/fbcdn.net/a.jpg').ok, false);
});

test('checkUrl accepts the allowlisted media hosts', () => {
  for (const url of [
    'https://scontent.cdninstagram.com/a.jpg',
    'https://scontent-ams4-1.xx.fbcdn.net/a.jpg',
    'https://lookaside.fbsbx.com/a.jpg',
    'https://login.sendpulse.com/media/a.jpg',
    'https://bucket.s3.eu-central-1.amazonaws.com/a.jpg',
  ]) assert.equal(checkUrl(url).ok, true, url);
});

test('a blocked URL never reaches fetch', async () => {
  const m = mockFetch(() => { throw new Error('should not be called'); });
  try {
    await assert.rejects(downloadImage('https://127.0.0.1/a.jpg'), /allowlist/);
    assert.equal(m.calls.length, 0);
  } finally { m.restore(); }
});

test('redirects are rejected', async () => {
  const m = mockFetch(() => new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/' } }));
  try {
    await assert.rejects(downloadImage('https://scontent.cdninstagram.com/a.jpg'), /Redirects/);
    assert.equal(m.calls[0].init.redirect, 'manual');
  } finally { m.restore(); }
});

test('wrong content type is rejected', async () => {
  const m = mockFetch(() => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }));
  try {
    await assert.rejects(downloadImage('https://scontent.cdninstagram.com/a.jpg'), /content type/);
  } finally { m.restore(); }
});

test('declared and streamed size limits are enforced', async () => {
  const big = Buffer.alloc(5 * 1024 * 1024 + 1);
  const m1 = mockFetch(() => new Response(big, { headers: { 'content-type': 'image/jpeg', 'content-length': String(big.length) } }));
  try {
    await assert.rejects(downloadImage('https://scontent.cdninstagram.com/a.jpg'), /too large/);
  } finally { m1.restore(); }

  const m2 = mockFetch(() => new Response(big, { headers: { 'content-type': 'image/jpeg' } }));
  try {
    await assert.rejects(downloadImage('https://scontent.cdninstagram.com/a.jpg'), /size limit/);
  } finally { m2.restore(); }
});

test('a valid image and a valid voice note download', async () => {
  const m = mockFetch((call) => new Response(JPEG_BYTES, {
    headers: { 'content-type': call.url.includes('voice') ? 'audio/ogg; codecs=opus' : 'image/jpeg' },
  }));
  try {
    const image = await downloadImage('https://scontent.cdninstagram.com/a.jpg');
    assert.equal(image.contentType, 'image/jpeg');
    assert.equal(image.buffer.length, JPEG_BYTES.length);

    const audio = await downloadAudio('https://login.sendpulse.com/voice.ogg');
    assert.equal(audio.contentType, 'audio/ogg');
  } finally { m.restore(); }
});
