/**
 * Finds product model names in free text, using the model dictionary of a site.
 *
 * Only names written exactly are accepted. Misspellings are left to the AI
 * step. A model name that is also an everyday word (a "weak name") counts
 * only when a product word sits next to it, or when the message is very short.
 */

/** Messages with this many words or fewer accept a model name on its own. */
const SHORT_MESSAGE_WORDS = 4;

export const tokenize = (text, locale = 'en') =>
  String(text || '')
    .normalize('NFC')
    .toLocaleLowerCase(locale)
    .split(/[^0-9\p{L}]+/u)
    .filter(Boolean);

/** Model names found in a customer message, in order of appearance, without repeats. */
export function findModelNames(text, site, limit = 2) {
  const words = tokenize(text, site.locale);
  const short = words.length <= SHORT_MESSAGE_WORDS;
  const found = [];
  words.forEach((w, i) => {
    if (!site.models.has(w) || site.shapeWords.has(w) || found.includes(w)) return;
    const nextToProductWord =
      site.productWords.has(words[i + 1] || '') || site.productWords.has(words[i - 1] || '');
    const strong = w.length >= 4 && !site.weakNames.has(w);
    if (nextToProductWord || (strong && short) || (strong && w.length >= 5)) found.push(w);
  });
  return found.slice(0, limit);
}

const cleanWord = (w) => w.normalize('NFC').replace(/[^0-9\p{L}-]/gu, '');

/**
 * Candidate model names from a post caption. Known dictionary names come
 * first, then capitalized words that are not stopwords. Captions often start
 * with a slogan, so the first word alone is not enough.
 */
export function captionCandidates(caption, site, limit = 3) {
  const raw = String(caption || '')
    .split(/[\s|,.:;!?()#'"’]+/)
    .map(cleanWord)
    .filter(Boolean);
  const lower = (w) => w.toLocaleLowerCase(site.locale);
  const known = raw.map(lower).filter((w) => site.models.has(w));
  const proper = raw
    .filter((w) => /^\p{Lu}/u.test(w) && w.length >= 3)
    .map(lower)
    .filter((w) => !site.captionStopwords.has(w));
  return [...new Set([...known, ...proper])].slice(0, limit);
}

/** First word of a model name written in an image, usable as a one-word search query. */
export function searchQuery(model, locale = 'en') {
  const first = String(model || '').trim().split(/\s+/)[0] || '';
  const word = cleanWord(first).toLocaleLowerCase(locale);
  return word.length >= 2 ? word : null;
}
