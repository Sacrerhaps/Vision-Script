/**
 * The model dictionary of a site comes from its configuration (the "models"
 * list). This module also builds that list from catalog data, so it does not
 * have to be typed by hand: see scripts/build-models.js.
 */

/** Distinct first words of product names, lower-cased, at least three letters. */
export function modelNamesFromProducts(products, locale = 'en') {
  const names = new Set();
  for (const p of products) {
    const first = String(p?.name || '').trim().split(/\s+/)[0] || '';
    const word = first.normalize('NFC').replace(/[^0-9\p{L}-]/gu, '').toLocaleLowerCase(locale);
    if (word.length >= 3 && !/^\d+$/.test(word)) names.add(word);
  }
  return [...names].sort();
}

/** Prompt hint for transcription: short context plus the model names. */
export function modelHint(site) {
  return [...site.models].join(', ');
}
