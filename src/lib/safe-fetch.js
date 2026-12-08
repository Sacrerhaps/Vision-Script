/**
 * Media URLs come from chat messages, so they are attacker-influenced and are
 * never fetched as they are. This layer enforces the scheme, a host
 * allowlist, no redirects, a timeout, a size limit and a content type check.
 * Private and loopback addresses fail the host allowlist.
 */

import { readLimited } from './http.js';

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 8000;

/** WhatsApp sends ogg/opus, Instagram sends an mp4 container. */
const AUDIO_TYPES = new Set([
  'audio/ogg', 'audio/opus', 'audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/aac',
  'audio/wav', 'audio/x-wav', 'audio/webm', 'audio/amr', 'video/mp4',
]);
const AUDIO_MAX_BYTES = 15 * 1024 * 1024;

/** SendPulse media storage and the Meta CDNs that serve Instagram attachments. */
const ALLOWED_HOSTS = [
  /(^|\.)s3\.[a-z0-9-]+\.amazonaws\.com$/i,
  /^login\.sendpulse\.com$/i,
  /(^|\.)cdninstagram\.com$/i,
  /(^|\.)fbcdn\.net$/i,
  /^lookaside\.fbsbx\.com$/i,
];

export function checkUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: 'URL could not be parsed.' };
  }
  if (u.protocol !== 'https:') {
    return { ok: false, reason: `Only https is accepted (${u.protocol}).` };
  }
  if (!ALLOWED_HOSTS.some((re) => re.test(u.hostname))) {
    return { ok: false, reason: `Host is not on the allowlist: ${u.hostname}` };
  }
  return { ok: true, url: u };
}

export const downloadImage = (raw) => download(raw, { types: IMAGE_TYPES, limit: IMAGE_MAX_BYTES });
export const downloadAudio = (raw) => download(raw, { types: AUDIO_TYPES, limit: AUDIO_MAX_BYTES });

async function download(raw, { types, limit }) {
  const check = checkUrl(raw);
  if (!check.ok) throw new Error(check.reason);

  // Workers do not support redirect: 'error'. 'manual' plus an explicit
  // rejection gives the same guarantee.
  const res = await fetch(check.url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status >= 300 && res.status < 400) throw new Error('Redirects are not allowed.');
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}).`);

  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!types.has(type)) throw new Error(`Unexpected content type: ${type || 'unknown'}`);

  const declared = Number(res.headers.get('content-length') || 0);
  if (declared && declared > limit) throw new Error(`File is too large (${declared} bytes).`);

  const buffer = await readLimited(res, limit);
  return { buffer, contentType: type };
}
