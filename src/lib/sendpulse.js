const API = 'https://api.sendpulse.com';

export const CHANNELS = new Set(['telegram', 'instagram', 'facebook', 'whatsapp']);

/** Tokens last one hour. They are cached per API id. */
const tokens = new Map();
const inflight = new Map();

export function resetTokenCache() {
  tokens.clear();
  inflight.clear();
}

function checkChannel(channel) {
  if (!CHANNELS.has(channel)) throw new Error(`Invalid channel: ${channel}`);
  return channel;
}

/** Parallel requests share one token call while it is in flight. */
export async function getToken({ id, secret }) {
  const cached = tokens.get(id);
  if (cached && Date.now() < cached.until) return cached.value;
  if (inflight.has(id)) return inflight.get(id);

  const pending = (async () => {
    const res = await fetch(`${API}/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant_type: 'client_credentials', client_id: id, client_secret: secret }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) {
      throw new Error(
        `SendPulse token request failed (HTTP ${res.status}). ` +
        'The credentials may be wrong or the plan may not include the API.',
      );
    }
    // 60 seconds of margin against clock drift.
    const until = Date.now() + Math.max(0, (body.expires_in ?? 3600) - 60) * 1000;
    tokens.set(id, { value: body.access_token, until });
    return body.access_token;
  })().finally(() => inflight.delete(id));

  inflight.set(id, pending);
  return pending;
}

/** On 401 or 403 the cached token is dropped and the call is retried once with a new one. */
async function request(creds, method, path, { params, body } = {}) {
  const run = async (token) => {
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(params ?? {})) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    const init = { method, headers: { Authorization: `Bearer ${token}` } };
    if (body) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    return fetch(url, init);
  };

  let res = await run(await getToken(creds));
  if (res.status === 401 || res.status === 403) {
    tokens.delete(creds.id);
    res = await run(await getToken(creds));
  }

  const parsed = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`SendPulse ${path} failed (HTTP ${res.status}): ${JSON.stringify(parsed).slice(0, 200)}`);
  }
  return parsed;
}

/** Responses are sometimes {data: [...]} and sometimes a bare array. */
function unwrap(body) {
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.data)) return body.data;
  return [];
}

/** Newest messages first. */
export async function listMessages(creds, contactId, { channel = 'telegram', size = 5 } = {}) {
  return unwrap(await request(creds, 'GET', `/${checkChannel(channel)}/chats/messages`, {
    params: { contact_id: contactId, size, order: 'desc' },
  }));
}

/** Writes a contact variable. The AI step of the flow reads it. */
export async function setContactVariable(creds, contactId, name, value, channel = 'telegram') {
  return request(creds, 'POST', `/${checkChannel(channel)}/contacts/setVariable`, {
    body: {
      contact_id: contactId,
      variables: [{ variable_name: name, variable_value: value }],
    },
  });
}

/** The raw message shape differs by channel. Several locations are tried. */
const payloadOf = (message) => message?.data ?? message?.channel_data?.message ?? message ?? {};

/** Image reference of a message: a Telegram file_id or a direct URL. */
export function extractPhoto(message) {
  const d = payloadOf(message);

  // Telegram sends the same photo in several sizes. The largest is used.
  const photos = Array.isArray(d.photo) ? d.photo : Array.isArray(d.message?.photo) ? d.message.photo : null;
  if (photos?.length) {
    const largest = photos.reduce((a, b) =>
      (b?.file_size ?? b?.width ?? 0) > (a?.file_size ?? a?.width ?? 0) ? b : a);
    if (largest?.file_id) return { kind: 'telegram_file_id', fileId: largest.file_id };
  }

  // Only image attachments count as a URL source. For other types the URL can be text the user typed.
  const attachment = Array.isArray(d.attachments) ? d.attachments[0] : null;
  if (attachment?.type === 'image' && attachment?.payload?.url) {
    return { kind: 'direct_url', url: attachment.payload.url };
  }

  const url =
    (typeof d.photo === 'string' ? d.photo : null) ??
    d.photo?.url ??
    (typeof d.image === 'string' ? d.image : null) ??
    d.image?.url ??
    d.image?.link ??
    d.media?.url ??
    null;
  if (url) return { kind: 'direct_url', url };

  const singleFileId = d.document?.file_id ?? d.file_id;
  if (singleFileId) return { kind: 'telegram_file_id', fileId: singleFileId };

  return null;
}

/**
 * Voice note of a message. It is looked up before the image, because a
 * WhatsApp voice note also arrives with a media URL.
 */
export function extractAudio(message) {
  const d = payloadOf(message);

  const tg = d.voice ?? d.audio ?? d.message?.voice ?? d.message?.audio;
  if (tg?.file_id) return { kind: 'telegram_file_id', fileId: tg.file_id };

  const attachment = Array.isArray(d.attachments) ? d.attachments[0] : null;
  if (attachment?.type === 'audio' && attachment?.payload?.url) {
    return { kind: 'direct_url', url: attachment.payload.url };
  }

  const wa = d.audio ?? d.voice;
  const url = (typeof wa === 'string' ? wa : null) ?? wa?.url ?? wa?.link ?? null;
  if (url) return { kind: 'direct_url', url };

  if (d.type === 'audio' && (d.media?.url || d.url)) return { kind: 'direct_url', url: d.media?.url || d.url };
  return null;
}

/** Text of a message. */
export function messageText(message) {
  const d = payloadOf(message);
  const candidate = d.text?.body ?? d.text?.text ?? d.text ?? d.caption ?? d.message?.text ?? d.body ?? '';
  return typeof candidate === 'string' ? candidate : '';
}

/** True for messages sent by the customer. Unknown direction counts as incoming. */
export function isIncoming(message) {
  const direction = message?.direction ?? message?.type;
  return direction === undefined || /in|incoming|1/i.test(String(direction));
}
