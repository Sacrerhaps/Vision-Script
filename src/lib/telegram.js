import { readLimited } from './http.js';

const API = 'https://api.telegram.org';

/** Telegram bots can download files up to 20 MB. */
const MAX_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 10000;

/**
 * A file_id cannot be downloaded directly. getFile returns a file_path
 * first, and the file is then fetched from a URL that contains the bot token.
 */
export async function getFilePath(botToken, fileId) {
  const res = await fetch(
    `${API}/bot${botToken}/getFile?file_id=${encodeURIComponent(fileId)}`,
    { signal: AbortSignal.timeout(TIMEOUT_MS) },
  );
  const body = await res.json().catch(() => ({}));

  if (!res.ok || !body.ok || !body.result?.file_path) {
    // The Telegram description does not contain the token, so it is safe to report.
    throw new Error(`Telegram getFile failed: ${body.description ?? `HTTP ${res.status}`}`);
  }
  const size = body.result.file_size;
  if (size && size > MAX_BYTES) {
    throw new Error(`File is too large (${size} bytes), the Telegram download limit is 20 MB.`);
  }
  return body.result.file_path;
}

/**
 * Downloads a file in chunks and stops at the size limit. The URL contains the
 * bot token, so it is never put in an error message or a log line.
 */
export async function downloadFile(botToken, filePath, { audio = false } = {}) {
  const res = await fetch(`${API}/file/bot${botToken}/${filePath}`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status >= 300 && res.status < 400) throw new Error('Telegram file redirect rejected.');
  if (!res.ok) throw new Error(`Telegram file download failed (HTTP ${res.status}).`);

  const declared = Number(res.headers.get('content-length') || 0);
  if (declared && declared > MAX_BYTES) throw new Error(`File is too large (${declared} bytes).`);

  const buffer = await readLimited(res, MAX_BYTES);

  // Telegram serves files as application/octet-stream, which vision APIs
  // reject. The type is taken from the file signature first, from the header
  // only if it is image/*, and from the extension as a last resort.
  const header = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (audio) {
    return { buffer, contentType: header.startsWith('audio/') ? header : audioTypeFromPath(filePath) };
  }
  const contentType = sniffImageType(buffer) || (header.startsWith('image/') ? header : imageTypeFromPath(filePath));
  if (!contentType.startsWith('image/')) throw new Error('Downloaded content is not an image.');
  return { buffer, contentType };
}

function sniffImageType(b) {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  if (b.subarray(0, 3).toString('ascii') === 'GIF') return 'image/gif';
  return null;
}

/** Telegram voice messages come as .oga, other audio keeps its extension. */
function audioTypeFromPath(filePath) {
  const ext = filePath.split('.').pop()?.toLowerCase();
  if (ext === 'mp3') return 'audio/mpeg';
  if (ext === 'm4a') return 'audio/mp4';
  if (ext === 'wav') return 'audio/wav';
  return 'audio/ogg';
}

function imageTypeFromPath(filePath) {
  const ext = filePath.split('.').pop()?.toLowerCase();
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  return 'image/jpeg';
}

/** Vision APIs accept images as data URIs. */
export function toDataUri({ buffer, contentType }) {
  return `data:${contentType};base64,${buffer.toString('base64')}`;
}
