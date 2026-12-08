/**
 * Adds real catalog entries to the summaries, so the AI step of the flow
 * quotes existing product pages instead of guessing.
 */

import { searchProducts } from './lib/catalog.js';
import { findModelNames, captionCandidates, searchQuery } from './lib/text-match.js';
import { shareSummary } from './lib/ig-share.js';
import { toSummary } from './lib/vision.js';

export const MAX_SUMMARY = 1500;

export function productList(products) {
  return products.map((p) => `${p.name}${p.price ? ` (${p.price})` : ''}: ${p.url}`).join(' • ');
}

/** Catalog entries for model names found in a customer's text. Empty string if nothing matches. */
export async function textSiteMatch(text, site, messages) {
  const parts = [];
  for (const candidate of findModelNames(text, site, 2)) {
    const products = await searchProducts(site, candidate, { limit: 3 }).catch(() => []);
    if (products.length) parts.push(`${candidate}: ${productList(products)}`);
  }
  if (!parts.length) return '';
  return messages.t('siteMatchText', { list: parts.join(' | ') });
}

/** Share summary plus the first catalog match among the caption's candidate names. */
export async function richShareSummary(share, site, messages) {
  let summary = shareSummary(share, messages);
  try {
    for (const candidate of captionCandidates(share.caption, site)) {
      const products = await searchProducts(site, candidate, { limit: 3 }).catch(() => []);
      if (products.length) {
        summary += messages.t('siteMatchShare', { list: productList(products) });
        break;
      }
    }
  } catch { /* a failed search leaves the plain summary */ }
  return summary.slice(0, MAX_SUMMARY);
}

/** If the model name written in the image exists in the catalog, the real pages are attached. */
export async function richImageSummary(description, site, messages) {
  let summary = toSummary(description, messages);
  const query = searchQuery(description.model_name, site.locale);
  if (!query) return summary;
  try {
    const products = await searchProducts(site, query, { limit: 3 });
    if (products.length) summary += messages.t('siteMatchImage', { list: productList(products) });
  } catch { /* a failed search leaves the description */ }
  return summary.slice(0, MAX_SUMMARY);
}
