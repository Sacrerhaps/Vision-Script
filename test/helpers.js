import { readFileSync } from 'node:fs';
import { resetTokenCache } from '../src/lib/sendpulse.js';

export const SECRET = 'test-bridge-secret';

export const ENV = {
  BRIDGE_SECRET: SECRET,
  SENDPULSE_ID: 'test-id',
  SENDPULSE_SECRET: 'test-secret',
  OPENAI_API_KEY: 'sk-test',
  TELEGRAM_BOT_TOKEN: '123456:TEST',
};

export const CATEGORY_HTML = readFileSync(new URL('./fixtures/category.html', import.meta.url), 'utf8');

export const jsonRes = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const htmlRes = (body, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });

/**
 * Replaces globalThis.fetch with a recorder. The handler gets a plain call
 * object { url, method, headers, body } and returns a Response. No request
 * leaves the process.
 */
export function mockFetch(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const call = {
      url: String(input),
      method: init.method || 'GET',
      headers: init.headers || {},
      body: init.body,
      init,
    };
    calls.push(call);
    const res = await handler(call);
    if (!res) throw new Error(`Unexpected request in test: ${call.method} ${call.url}`);
    return res;
  };
  resetTokenCache();
  return {
    calls,
    restore() { globalThis.fetch = original; },
    find: (pattern) => calls.filter((c) => c.url.includes(pattern)),
  };
}

/** Standard SendPulse responses: token, message list, variable write. */
export function sendpulseMock(messages) {
  return (call) => {
    if (call.url.endsWith('/oauth/access_token')) return jsonRes({ access_token: 'tok', expires_in: 3600 });
    if (call.url.includes('/chats/messages')) {
      const list = typeof messages === 'function' ? messages(call) : messages;
      return jsonRes({ data: list });
    }
    if (call.url.endsWith('/contacts/setVariable')) return jsonRes({ success: true });
    return null;
  };
}

export const post = (body, secret = SECRET) =>
  new Request('https://worker.test/api/vision', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(secret ? { 'x-bridge-secret': secret } : {}) },
    body: JSON.stringify(body),
  });

export const incoming = (id, data, extra = {}) => ({
  id,
  direction: 'in',
  created_at: new Date().toISOString(),
  data,
  ...extra,
});

/** Smallest byte sequence that sniffs as JPEG. */
export const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 1)]);
