/**
 * Transcribes a voice note with OpenAI. The text ends up in a flow variable,
 * so template markers and control characters are stripped.
 */

const OPENAI_TRANSCRIBE = 'https://api.openai.com/v1/audio/transcriptions';
const TIMEOUT_MS = 30000;
const MAX_TEXT = 1000;

const EXTENSIONS = {
  'audio/ogg': 'ogg',
  'audio/opus': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'audio/amr': 'amr',
  'video/mp4': 'mp4',
};

/** Smaller transcription models tend to turn unusual model names into common words. */
export function transcribeModel(env = {}) {
  return env.TRANSCRIBE_MODEL || 'gpt-4o-transcribe';
}

export function cleanText(v) {
  return String(v || '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\{\{|\}\}/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TEXT);
}

export async function transcribeAudio(apiKey, { buffer, contentType }, { model, hint = '', language = '' } = {}) {
  if (!apiKey) throw new Error('OPENAI_API_KEY is not set, cannot transcribe.');
  const type = EXTENSIONS[contentType] ? contentType : 'audio/ogg';
  const form = new FormData();
  form.append('model', model || transcribeModel());
  form.append('file', new Blob([buffer], { type }), `voice.${EXTENSIONS[type]}`);
  // Model names are not dictionary words. Without a hint they get replaced by similar common words.
  if (hint) form.append('prompt', hint.slice(0, 800));
  if (language) form.append('language', language);

  const res = await fetch(OPENAI_TRANSCRIBE, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Transcription failed (HTTP ${res.status}): ${body?.error?.message ?? ''}`);
  }
  return cleanText(body.text);
}
