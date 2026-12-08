import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSites, getSite } from '../src/config.js';
import { createMessages } from '../src/messages.js';
import { fetchCategory, isValidSlug, parseProducts, searchProducts } from '../src/lib/catalog.js';
import { handleCatalog } from '../src/handlers/catalog.js';
import { CATEGORY_HTML, ENV, htmlRes, jsonRes, mockFetch, post } from './helpers.js';

const config = loadSites({});
const shop = getSite(config, 'shop');
const market = getSite(config, 'market');
const messages = createMessages({});

test('the example configuration loads and the first site is the default', () => {
  assert.equal(config.defaultId, 'shop');
  assert.equal(getSite(config).brand, 'Example Store');
  assert.equal(getSite(config, 'unknown'), null);
  assert.ok(shop.models.has('atlas'));
});

test('SITES can be given as a JSON string and is validated', () => {
  const json = JSON.stringify({ a: { brand: 'A', catalog: { baseUrl: 'https://a.example.com' } } });
  assert.equal(loadSites({ SITES: json }).defaultId, 'a');
  assert.throws(() => loadSites({ SITES: JSON.stringify({ a: { brand: 'A', catalog: { baseUrl: 'http://a.example.com' } } }) }), /https/);
  assert.throws(() => loadSites({ SITES: JSON.stringify({ a: { catalog: { baseUrl: 'https://a.example.com' } } }) }), /brand/);
});

test('parseProducts reads name, price and URL from the example store', () => {
  const products = parseProducts(CATEGORY_HTML, shop.catalog);
  assert.deepEqual(products, [
    { name: 'Atlas Executive Chair', price: '1,249.00 USD', url: 'https://shop.example.com/atlas-executive-chair' },
    { name: 'Birch Meeting Table & Stand', price: '2,310.50 USD', url: 'https://shop.example.com/birch-meeting-table' },
  ]);
});

test('parseProducts drops duplicates, other hosts and cards without a price', () => {
  const urls = parseProducts(CATEGORY_HTML, shop.catalog).map((p) => p.url);
  assert.equal(new Set(urls).size, urls.length);
  assert.ok(!urls.some((u) => u.includes('other.example.net')));
  assert.ok(!urls.some((u) => u.includes('elm-cabinet')));
});

test('parseProducts returns nothing for unrelated HTML', () => {
  assert.deepEqual(parseProducts('<html><body>nothing here</body></html>', shop.catalog), []);
});

test('slug validation', () => {
  assert.equal(isValidSlug('office-chairs'), true);
  for (const bad of ['', 'Office', '../etc', 'a/b', 'a b', 'a--b', null, 'x'.repeat(81)]) {
    assert.equal(isValidSlug(bad), false, String(bad));
  }
});

test('searchProducts requests the configured origin and search path', async () => {
  const m = mockFetch(() => htmlRes(CATEGORY_HTML));
  try {
    const found = await searchProducts(shop, 'Atlas', { limit: 1 });
    assert.equal(found.length, 1);
    assert.equal(m.calls[0].url, 'https://shop.example.com/search?q=atlas');
    assert.equal(m.calls[0].init.redirect, 'manual');
  } finally { m.restore(); }
});

test('searchProducts rejects words that could change the request', async () => {
  const m = mockFetch(() => htmlRes(CATEGORY_HTML));
  try {
    for (const bad of ['a', 'atlas&x=1', 'atlas chair', '../x', '']) {
      await assert.rejects(searchProducts(shop, bad), /Invalid search word/, bad);
    }
    assert.equal(m.calls.length, 0);
  } finally { m.restore(); }
});

test('searchProducts rejects a redirect', async () => {
  const m = mockFetch(() => new Response(null, { status: 301, headers: { location: 'https://evil.example.org/' } }));
  try {
    await assert.rejects(searchProducts(shop, 'atlas'), /redirect/);
  } finally { m.restore(); }
});

test('woocommerce search keeps only links on the configured origin', async () => {
  const m = mockFetch(() => jsonRes([
    { name: 'Larch Chair | Chairs', permalink: 'https://market.example.com/larch-chair' },
    { name: 'Elsewhere', permalink: 'https://evil.example.org/larch' },
    { name: 'Bad', permalink: 42 },
  ]));
  try {
    const found = await searchProducts(market, 'larch');
    assert.deepEqual(found, [{ name: 'Larch Chair', price: '', url: 'https://market.example.com/larch-chair' }]);
    assert.ok(m.calls[0].url.startsWith('https://market.example.com/wp-json/wc/store/v1/products?search=larch'));
  } finally { m.restore(); }
});

test('fetchCategory filters by keyword and builds a plain text list', async () => {
  const m = mockFetch(() => htmlRes(CATEGORY_HTML));
  try {
    const all = await fetchCategory(shop, 'office-chairs', {}, messages);
    assert.equal(all.total, 2);
    assert.equal(m.calls[0].url, 'https://shop.example.com/c/office-chairs');
    assert.match(all.text, /Atlas Executive Chair: 1,249.00 USD/);

    const filtered = await fetchCategory(shop, 'office-chairs', { keyword: 'birch' }, messages);
    assert.equal(filtered.total, 1);

    const noMatch = await fetchCategory(shop, 'office-chairs', { keyword: 'zzz' }, messages);
    assert.equal(noMatch.total, 2);
  } finally { m.restore(); }
});

test('fetchCategory says so when a category is empty', async () => {
  const m = mockFetch(() => htmlRes('<html></html>'));
  try {
    const empty = await fetchCategory(shop, 'office-chairs', {}, messages);
    assert.equal(empty.total, 0);
    assert.equal(empty.text, messages.t('noProducts'));
  } finally { m.restore(); }
});

test('catalog endpoint validates the slug and returns products', async () => {
  const m = mockFetch(() => htmlRes(CATEGORY_HTML));
  try {
    const bad = await handleCatalog(post({ category: '../admin' }), ENV);
    assert.equal(bad.status, 400);
    assert.equal(m.calls.length, 0);

    const ok = await handleCatalog(post({ category: 'office-chairs', limit: 1 }), ENV);
    const body = await ok.json();
    assert.equal(body.ok, true);
    assert.equal(body.products.length, 1);
  } finally { m.restore(); }
});
