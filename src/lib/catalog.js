/**
 * Reads products (name, current price, URL) from a store configured in
 * SITES. Two catalog types exist:
 *
 *   html         category and search pages that list product cards
 *   woocommerce  the public WooCommerce Store API (search only, no prices)
 *
 * Safety: only the configured https origin is requested. Category slugs and
 * search words are validated, so customer input cannot make the Worker fetch
 * an arbitrary address. Page size and request time are limited.
 */

import { readLimited } from './http.js';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEARCH_RE = /^[\p{L}\p{N}-]{2,30}$/u;
const TIMEOUT_MS = 8000;
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_PRODUCTS = 40;
const USER_AGENT = 'vision-script/1.0 (catalog lookup)';

export function isValidSlug(slug) {
  return typeof slug === 'string' && slug.length > 0 && slug.length <= 80 && SLUG_RE.test(slug);
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const ENTITIES = { '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' };
function decodeEntities(s) {
  return s
    .replace(/&(amp|quot|apos|lt|gt|nbsp);/g, (m) => ENTITIES[m] || m)
    .replace(/&#0?39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(Number(n)); } catch { return ''; } });
}

/** SEO titles look like "Name | Category | Tagline". The first part is the real name. */
function cleanName(raw) {
  const name = decodeEntities(raw).replace(/\s+/g, ' ').trim();
  return name.split('|')[0].trim() || name;
}

/**
 * A product card is a link with a title attribute, followed shortly by the
 * sale price element. The lazy window pairs a link with the nearest price,
 * so cards without a price (out of stock) are skipped. Results are unique by URL.
 */
export function parseProducts(html, catalog) {
  const origin = escapeRegExp(catalog.origin);
  const priceClass = escapeRegExp(catalog.priceClass);
  const currency = catalog.currency ? `\\s*${escapeRegExp(catalog.currency)}` : '';
  const re = new RegExp(
    `<a[^>]+href="(${origin}/[^"#?]+)"[^>]*\\btitle="([^"]+)"[\\s\\S]{0,700}?${priceClass}[^>]*>\\s*(\\d[\\d.,]*\\d)${currency}`,
    'gi',
  );
  const seen = new Set();
  const products = [];
  let m;
  while ((m = re.exec(html)) !== null && products.length < MAX_PRODUCTS) {
    const url = m[1];
    if (seen.has(url)) continue;
    seen.add(url);
    products.push({ name: cleanName(m[2]), price: `${m[3]} ${catalog.currency}`.trim(), url });
  }
  return products;
}

async function fetchText(url, accept) {
  const res = await fetch(url, {
    // Workers do not support redirect: 'error'. 'manual' plus a check is equivalent.
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'user-agent': USER_AGENT, accept },
  });
  if (res.status >= 300 && res.status < 400) throw new Error('Unexpected redirect.');
  if (!res.ok) throw new Error(`Page request failed (HTTP ${res.status}).`);
  const buffer = await readLimited(res, MAX_BYTES, 'truncate');
  return { text: buffer.toString('utf8'), type: (res.headers.get('content-type') || '').toLowerCase() };
}

const clampLimit = (limit, fallback, max) => Math.min(Math.max(Number(limit) || fallback, 1), max);

/** Searches the store for one word. Returns product page links, with prices where the catalog has them. */
export async function searchProducts(site, word, { limit = 5 } = {}) {
  const catalog = site.catalog;
  const query = String(word || '').trim().toLocaleLowerCase(site.locale);
  if (!SEARCH_RE.test(query)) throw new Error('Invalid search word.');
  const n = clampLimit(limit, 5, 10);

  if (catalog.type === 'woocommerce') {
    const url = `${catalog.origin}/wp-json/wc/store/v1/products?search=${encodeURIComponent(query)}&per_page=${n}`;
    const { text } = await fetchText(url, 'application/json');
    const list = JSON.parse(text);
    if (!Array.isArray(list)) return [];
    return list
      .filter((p) => p && typeof p.permalink === 'string' && p.permalink.startsWith(`${catalog.origin}/`))
      .slice(0, n)
      .map((p) => ({ name: cleanName(String(p.name || '')), price: '', url: p.permalink }));
  }

  const url = catalog.origin + catalog.searchPath.replace('{query}', encodeURIComponent(query));
  const { text, type } = await fetchText(url, 'text/html');
  if (!type.includes('text/html')) throw new Error(`Unexpected content type: ${type || 'unknown'}`);
  return parseProducts(text, catalog).slice(0, n);
}

/** Fetches a category page. An optional keyword filters the list; with no match the full list is kept. */
export async function fetchCategory(site, slug, { keyword, limit } = {}, messages) {
  const catalog = site.catalog;
  if (catalog.type !== 'html') throw new Error('Categories are only supported for html catalogs.');
  if (!isValidSlug(slug)) throw new Error('Invalid category slug.');

  const { text, type } = await fetchText(catalog.origin + catalog.categoryPath.replace('{slug}', slug), 'text/html');
  if (!type.includes('text/html')) throw new Error(`Unexpected content type: ${type || 'unknown'}`);
  let products = parseProducts(text, catalog);

  if (keyword && typeof keyword === 'string') {
    const k = keyword.toLocaleLowerCase(site.locale);
    const filtered = products.filter((p) => p.name.toLocaleLowerCase(site.locale).includes(k));
    if (filtered.length) products = filtered;
  }

  const shown = products.slice(0, clampLimit(limit, 12, MAX_PRODUCTS));

  // Telegram has no cards or carousels. A ready plain-text list lets the bot show
  // the result directly. It goes to the customer, so it has no long dashes.
  const listText = shown.length
    ? shown.map((p) => `• ${p.name}: ${p.price}`).join('\n')
    : messages.t('noProducts');

  return { category: slug, total: products.length, products: shown, text: listText };
}
