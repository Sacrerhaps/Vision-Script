import crypto from 'node:crypto';
import { constantTimeEqual, jsonResponse, readJson } from '../lib/http.js';
import {
  CHANNELS, listMessages, setContactVariable, extractPhoto, extractAudio, messageText, isIncoming,
} from '../lib/sendpulse.js';
import { getFilePath, downloadFile, toDataUri } from '../lib/telegram.js';
import { downloadImage, downloadAudio } from '../lib/safe-fetch.js';
import { transcribeAudio, transcribeModel } from '../lib/transcribe.js';
import { describeImage, resolveProvider } from '../lib/vision.js';
import { extractIgShare } from '../lib/ig-share.js';
import { modelHint } from '../lib/model-names.js';
import { loadSites, getSite } from '../config.js';
import { createMessages } from '../messages.js';
import { createMemoryLock, createDurableLock } from '../contact-lock.js';
import { MAX_SUMMARY, textSiteMatch, richShareSummary, richImageSummary } from '../enrich.js';

const DEFAULT_VARIABLE = 'image_description';

/** Window for picking an attachment when the flow does not send a message id. Older photos are ignored. */
const FRESH_SECONDS = 180;

/** A shared post this recent still counts as context for a follow-up question. */
const SHARE_CONTEXT_SECONDS = 900;

const MAX_DEBOUNCE_MS = 8000;

const memoryLock = createMemoryLock();

function lockFor(env, deps) {
  if (deps.lock) return deps.lock;
  return env.CONTACT_LOCK ? createDurableLock(env.CONTACT_LOCK) : memoryLock;
}

/**
 * Called from the "API request" block of a SendPulse flow.
 * Body: { contact_id, channel?, site?, message_id?, debounce_ms? }
 * The endpoint is public, so it is protected by a shared secret.
 *
 * deps is for tests: { lock, sleep }.
 */
export async function handleVision(request, env, deps = {}) {
  const trace = crypto.randomUUID();

  if (request.method !== 'POST') {
    return jsonResponse(405, { ok: false, error: 'Only POST is accepted.' });
  }
  if (!env.BRIDGE_SECRET) {
    console.error(trace, 'BRIDGE_SECRET is not set');
    return jsonResponse(500, { ok: false, trace });
  }
  if (!constantTimeEqual(request.headers.get('x-bridge-secret'), env.BRIDGE_SECRET)) {
    return jsonResponse(401, { ok: false, error: 'Unauthorized.' });
  }

  const messages = createMessages(env);
  const variable = env.CONTACT_VARIABLE || DEFAULT_VARIABLE;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

  let creds;
  let contactId;
  let channel = 'telegram';

  try {
    const config = loadSites(env);
    const body = await readJson(request);
    contactId = body.contact_id;
    channel = body.channel || 'telegram';

    if (!contactId) return jsonResponse(400, { ok: false, error: 'contact_id is required.' });
    if (!CHANNELS.has(channel)) return jsonResponse(400, { ok: false, error: 'Invalid channel.' });
    const site = getSite(config, body.site);
    if (!site) return jsonResponse(400, { ok: false, error: 'Invalid site.' });

    creds = { id: env.SENDPULSE_ID, secret: env.SENDPULSE_SECRET };
    const write = (summary) => safeWrite(creds, contactId, variable, summary, channel, trace);

    // Debounce, if the flow sends debounce_ms. In a burst of messages only the newest run
    // continues. This run waits, then checks whether it is still the newest one. If not,
    // it returns continue "0" and the flow filters it out before the AI step.
    const debounceMs = Math.min(Number(body.debounce_ms) || 0, MAX_DEBOUNCE_MS);
    if (debounceMs > 0 && !body.message_id) {
      const lock = lockFor(env, deps);
      const key = `${channel}:${contactId}`;
      const ticket = await lock.take(key);
      const before = latestIncomingId(await listMessages(creds, contactId, { channel, size: 5 }));
      await sleep(debounceMs);
      const after = latestIncomingId(await listMessages(creds, contactId, { channel, size: 5 }));
      const newMessageArrived = before && after && String(before) !== String(after);
      if (newMessageArrived || !(await lock.isLatest(key, ticket))) {
        return jsonResponse(200, { ok: true, continue: '0', has_image: false, summary: '' });
      }
    }

    const list = await listMessages(creds, contactId, { channel, size: 8 });

    // Shared Instagram post or reel: pass the caption on, no download needed.
    const share = pickShare(list, body.message_id);
    if (share) {
      const summary = await richShareSummary(share, site, messages);
      await write(summary);
      return jsonResponse(200, { ok: true, continue: '1', has_image: true, kind: 'ig_share', summary });
    }

    // Voice notes are checked before images: a WhatsApp voice note also has a media URL.
    const voice = pickFreshAttachment(list, body.message_id, extractAudio);
    if (voice) {
      const summary = await voiceSummary(voice, site, env, messages, trace);
      await write(summary);
      return jsonResponse(200, { ok: true, continue: '1', has_image: false, kind: 'voice', summary });
    }

    const photo = pickFreshAttachment(list, body.message_id, extractPhoto);
    if (!photo) {
      // Follow-up context: a customer shares a post and immediately asks "how much".
      // The run for the share can lose the debounce, or this run does not see the share.
      // A recent share is kept so the AI takes the model name from the caption instead of guessing.
      const recent = recentShare(list);
      if (recent) {
        const summary = await richShareSummary(recent, site, messages);
        await write(summary);
        return jsonResponse(200, { ok: true, continue: '1', has_image: true, kind: 'ig_share_context', summary });
      }
      const text = latestIncomingText(list);
      const summary = (messages.t('noImage') + await textSiteMatch(text, site, messages)).slice(0, MAX_SUMMARY);
      await write(summary);
      return jsonResponse(200, { ok: true, continue: '1', has_image: false, summary });
    }

    const file = await fetchAttachment(photo, env, { audio: false });
    const description = await describeImage(resolveProvider(env), toDataUri(file), {
      system: messages.t('visionSystem', { brand: site.brand, domain: site.domain }),
      schema: messages.t('visionSchema', { productTypes: site.productTypes.join(' | ') }),
    });
    const summary = await richImageSummary(description, site, messages);

    await write(summary);
    return jsonResponse(200, { ok: true, continue: '1', has_image: true, summary, detail: description });
  } catch (err) {
    // The internal error text is not returned. It can be matched to the server log by trace id.
    console.error(trace, 'vision', { contactId, channel, error: String(err?.message || err) });

    // Overwrite the variable so the previous photo's description does not go stale in the flow.
    if (creds && contactId) await safeWrite(creds, contactId, variable, messages.t('neutral'), channel, trace);

    return jsonResponse(200, { ok: false, continue: '1', has_image: false, summary: messages.t('neutral'), trace });
  }
}

/**
 * Picks the attachment (image or voice) that belongs to the triggering event.
 * With a message id only that message counts. Without one, only incoming
 * messages from the last FRESH_SECONDS count.
 */
export function pickFreshAttachment(list, messageId, extract, now = Date.now()) {
  for (const m of list) {
    if (messageId && String(m?.id) !== String(messageId)) continue;

    if (!messageId) {
      if (!isIncoming(m)) continue;
      const t = Date.parse(m?.created_at ?? m?.created ?? '');
      if (Number.isFinite(t) && (now - t) / 1000 > FRESH_SECONDS) continue;
    }

    const found = extract(m);
    if (found) return found;
  }
  return null;
}

/** Text of the newest incoming message. Bot replies are skipped. */
function latestIncomingText(list) {
  for (const m of list) {
    if (!isIncoming(m)) continue;
    return messageText(m);
  }
  return '';
}

/** Id of the newest incoming message. Bot replies are skipped. */
function latestIncomingId(list) {
  for (const m of list) {
    if (!isIncoming(m)) continue;
    return m?.id ?? null;
  }
  return null;
}

/** The share in the triggering message: the newest incoming one, or the one with the given id. */
function pickShare(list, messageId) {
  for (const m of list) {
    if (messageId && String(m?.id) !== String(messageId)) continue;
    if (!messageId && !isIncoming(m)) continue;
    const share = extractIgShare(m);
    if (share) return share;
    if (!messageId) break; // only the newest incoming message
  }
  return null;
}

/** An incoming share from the last SHARE_CONTEXT_SECONDS. */
function recentShare(list, now = Date.now()) {
  for (const m of list) {
    if (!isIncoming(m)) continue;
    const t = Date.parse(m?.created_at ?? m?.created ?? '');
    if (Number.isFinite(t) && (now - t) / 1000 > SHARE_CONTEXT_SECONDS) break;
    const share = extractIgShare(m);
    if (share) return share;
  }
  return null;
}

async function fetchAttachment(att, env, { audio }) {
  if (att.kind === 'telegram_file_id') {
    const token = env.TELEGRAM_BOT_TOKEN;
    if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not set.');
    return downloadFile(token, await getFilePath(token, att.fileId), { audio });
  }
  return audio ? downloadAudio(att.url) : downloadImage(att.url);
}

/** Downloads a voice note, transcribes it and treats it as a typed message, including model matches. */
async function voiceSummary(voice, site, env, messages, trace) {
  try {
    const file = await fetchAttachment(voice, env, { audio: true });
    const text = await transcribeAudio(env.OPENAI_API_KEY, file, {
      model: transcribeModel(env),
      hint: messages.t('voiceHint', { brand: site.brand, models: modelHint(site) }),
      language: site.language,
    });
    if (!text) return messages.t('voiceFailed');
    const summary = messages.t('voiceSummary', { text });
    return (summary + await textSiteMatch(text, site, messages)).slice(0, MAX_SUMMARY);
  } catch (err) {
    console.error(trace, 'transcription', String(err?.message || err));
    return messages.t('voiceFailed');
  }
}

/** A failed variable write must not stop the answer from returning. */
async function safeWrite(creds, contactId, name, summary, channel, trace) {
  try {
    await setContactVariable(creds, contactId, name, summary, channel);
  } catch (err) {
    console.error(trace, 'variable write failed', String(err?.message || err));
  }
}
