import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleVision } from '../src/handlers/vision.js';
import { createMemoryLock } from '../src/contact-lock.js';
import { DEFAULT_MESSAGES } from '../src/messages.js';
import {
  CATEGORY_HTML, ENV, JPEG_BYTES, htmlRes, incoming, jsonRes, mockFetch, post, sendpulseMock,
} from './helpers.js';

/** Routes the calls the handler makes to SendPulse, Telegram, OpenAI and the example store. */
function world({ messages, vision, transcript }) {
  const sendpulse = sendpulseMock(messages);
  return (call) => {
    const sp = sendpulse(call);
    if (sp) return sp;
    if (call.url.includes('api.telegram.org/bot') && call.url.includes('/getFile')) {
      return jsonRes({ ok: true, result: { file_path: 'photos/file_1.jpg', file_size: JPEG_BYTES.length } });
    }
    if (call.url.includes('api.telegram.org/file/bot')) {
      return new Response(JPEG_BYTES, { headers: { 'content-type': 'application/octet-stream' } });
    }
    if (call.url === 'https://api.openai.com/v1/chat/completions') {
      return vision ? vision(call) : jsonRes({ error: { message: 'no vision stub' } }, 500);
    }
    if (call.url === 'https://api.openai.com/v1/audio/transcriptions') {
      return jsonRes({ text: transcript ?? '' });
    }
    if (call.url.startsWith('https://shop.example.com/search')) return htmlRes(CATEGORY_HTML);
    return null;
  };
}

const visionReply = (obj) => () => jsonRes({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(obj) } }] });

const deps = () => ({ lock: createMemoryLock(), sleep: async () => {} });

function lastVariable(m) {
  const writes = m.find('/setVariable');
  assert.ok(writes.length > 0, 'no variable was written');
  return JSON.parse(writes.at(-1).body);
}

test('Telegram photo: downloaded, described, matched against the catalog, written to the variable', async () => {
  const m = mockFetch(world({
    messages: [incoming('m1', { photo: [{ file_id: 'small', file_size: 10 }, { file_id: 'big', file_size: 500 }] })],
    vision: visionReply({
      description: 'A grey executive chair with a high back.',
      medium: 'photo',
      product_type: 'chair',
      subtype: 'executive chair',
      color: 'grey',
      visible_text: 'ATLAS',
      model_name: 'Atlas',
      damage: false,
      confidence: 'high',
    }),
  }));
  try {
    const res = await handleVision(post({ contact_id: 'c1', channel: 'telegram' }), ENV, deps());
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.has_image, true);
    assert.equal(body.detail.model_name, 'Atlas');
    assert.match(body.summary, /grey executive chair/);
    assert.match(body.summary, /SITE MATCH/);
    assert.match(body.summary, /https:\/\/shop\.example\.com\/atlas-executive-chair/);

    // The largest Telegram size was requested.
    assert.match(m.find('/getFile')[0].url, /file_id=big/);

    // The vision request: default model, bearer key, image as a data URI.
    const vision = m.find('/chat/completions')[0];
    assert.equal(vision.headers.Authorization, 'Bearer sk-test');
    const sent = JSON.parse(vision.body);
    assert.equal(sent.model, 'gpt-4.1-mini');
    assert.match(sent.messages[1].content[1].image_url.url, /^data:image\/jpeg;base64,/);
    assert.match(sent.messages[0].content, /Example Store/);

    // The variable holds the same summary the response returned.
    const written = lastVariable(m);
    assert.equal(written.contact_id, 'c1');
    assert.equal(written.variables[0].variable_name, 'image_description');
    assert.equal(written.variables[0].variable_value, body.summary);
  } finally { m.restore(); }
});

test('VISION_MODEL and CONTACT_VARIABLE override the defaults', async () => {
  const m = mockFetch(world({
    messages: [incoming('m1', { photo: [{ file_id: 'a', file_size: 1 }] })],
    vision: visionReply({ description: 'A desk.', product_type: 'desk', confidence: 'high' }),
  }));
  try {
    const env = { ...ENV, VISION_MODEL: 'gpt-5-mini', CONTACT_VARIABLE: 'photo_note' };
    await handleVision(post({ contact_id: 'c1' }), env, deps());
    const sent = JSON.parse(m.find('/chat/completions')[0].body);
    assert.equal(sent.model, 'gpt-5-mini');
    assert.equal(sent.max_completion_tokens, 2000);
    assert.equal(sent.max_tokens, undefined);
    assert.equal(lastVariable(m).variables[0].variable_name, 'photo_note');
  } finally { m.restore(); }
});

test('an image the model cannot read tells the flow not to invent a product', async () => {
  const m = mockFetch(world({
    messages: [incoming('m1', { photo: [{ file_id: 'a', file_size: 1 }] })],
    vision: () => jsonRes({ choices: [{ finish_reason: 'stop', message: { content: 'not json' } }] }),
  }));
  try {
    const body = await (await handleVision(post({ contact_id: 'c1' }), ENV, deps())).json();
    assert.equal(body.ok, true);
    assert.match(body.summary, /could not be read/);
    assert.match(body.summary, /do not invent/i);
  } finally { m.restore(); }
});

test('vision failure returns the neutral text and overwrites the variable', async () => {
  const m = mockFetch(world({
    messages: [incoming('m1', { photo: [{ file_id: 'a', file_size: 1 }] })],
    vision: () => jsonRes({ error: { message: 'boom' } }, 500),
  }));
  try {
    const body = await (await handleVision(post({ contact_id: 'c1' }), ENV, deps())).json();
    assert.equal(body.ok, false);
    assert.equal(body.continue, '1');
    assert.equal(body.summary, DEFAULT_MESSAGES.neutral);
    assert.ok(body.trace);
    assert.ok(!JSON.stringify(body).includes('boom'));
    assert.equal(lastVariable(m).variables[0].variable_value, DEFAULT_MESSAGES.neutral);
  } finally { m.restore(); }
});

test('a text message with a known model name gets catalog matches', async () => {
  const m = mockFetch(world({
    messages: [incoming('m1', { text: 'How much is the Atlas chair?' })],
  }));
  try {
    const body = await (await handleVision(post({ contact_id: 'c1' }), ENV, deps())).json();
    assert.equal(body.has_image, false);
    assert.match(body.summary, /^There is no image in this message\./);
    assert.match(body.summary, /atlas-executive-chair/);
    assert.equal(m.find('/chat/completions').length, 0);
  } finally { m.restore(); }
});

test('an Instagram post share passes the caption on and adds catalog matches', async () => {
  const share = {
    attachments: [{
      type: 'ig_post',
      payload: { url: 'https://scontent.cdninstagram.com/x.jpg', title: 'New: Atlas executive chair {{evil}}' },
    }],
  };
  const m = mockFetch(world({ messages: [incoming('m1', share)] }));
  try {
    const body = await (await handleVision(post({ contact_id: 'c1', channel: 'instagram' }), ENV, deps())).json();
    assert.equal(body.kind, 'ig_share');
    assert.match(body.summary, /Post caption: "New: Atlas executive chair evil"/);
    assert.match(body.summary, /atlas-executive-chair/);
    // The image itself is not downloaded.
    assert.equal(m.find('cdninstagram').length, 0);
    assert.equal(m.find('/chat/completions').length, 0);
    assert.match(m.find('/instagram/contacts/setVariable')[0].url, /instagram/);
  } finally { m.restore(); }
});

test('a text follow-up right after a share keeps the share as context', async () => {
  const share = { attachments: [{ type: 'ig_reel', payload: { url: 'https://www.instagram.com/reel/abc/', title: 'Birch table' } }] };
  const m = mockFetch(world({
    messages: [incoming('m2', { text: 'how much?' }), incoming('m1', share)],
  }));
  try {
    const body = await (await handleVision(post({ contact_id: 'c1', channel: 'instagram' }), ENV, deps())).json();
    assert.equal(body.kind, 'ig_share_context');
    assert.match(body.summary, /Birch table/);
  } finally { m.restore(); }
});

test('a voice note is transcribed and matched like typed text', async () => {
  const m = mockFetch(world({
    messages: [incoming('m1', { voice: { file_id: 'v1' } })],
    transcript: 'what is the price of the birch table',
  }));
  try {
    const env = { ...ENV, TRANSCRIBE_MODEL: 'whisper-1' };
    const body = await (await handleVision(post({ contact_id: 'c1' }), env, deps())).json();
    assert.equal(body.kind, 'voice');
    assert.match(body.summary, /Transcript: "what is the price of the birch table"/);
    assert.match(body.summary, /birch-meeting-table/);

    const call = m.find('/audio/transcriptions')[0];
    assert.equal(call.headers.Authorization, 'Bearer sk-test');
    assert.equal(call.body.get('model'), 'whisper-1');
    assert.match(call.body.get('prompt'), /atlas/);
    assert.equal(call.body.get('language'), 'en');
  } finally { m.restore(); }
});

test('a voice note that cannot be transcribed gets the fallback instruction', async () => {
  const m = mockFetch(world({
    messages: [incoming('m1', { voice: { file_id: 'v1' } })],
    transcript: '',
  }));
  try {
    const body = await (await handleVision(post({ contact_id: 'c1' }), ENV, deps())).json();
    assert.equal(body.kind, 'voice');
    assert.equal(body.summary, DEFAULT_MESSAGES.voiceFailed);
  } finally { m.restore(); }
});

test('an old photo without a message id is ignored', async () => {
  const old = incoming('m1', { photo: [{ file_id: 'a', file_size: 1 }] }, {
    created_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
  });
  const m = mockFetch(world({ messages: [old] }));
  try {
    const body = await (await handleVision(post({ contact_id: 'c1' }), ENV, deps())).json();
    assert.equal(body.has_image, false);
    assert.equal(m.find('/getFile').length, 0);
  } finally { m.restore(); }
});

test('MESSAGES overrides replace the default texts', async () => {
  const m = mockFetch(world({ messages: [incoming('m1', { text: 'hello' })] }));
  try {
    const env = { ...ENV, MESSAGES: JSON.stringify({ noImage: 'Kein Bild.' }) };
    const body = await (await handleVision(post({ contact_id: 'c1' }), env, deps())).json();
    assert.equal(body.summary, 'Kein Bild.');
  } finally { m.restore(); }
});
