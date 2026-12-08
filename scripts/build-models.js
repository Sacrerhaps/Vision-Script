#!/usr/bin/env node
/**
 * Prints a "models" list for a site, built from its live catalog.
 *
 *   node scripts/build-models.js <site-id> <category-slug> [<category-slug> ...]
 *
 * Reads SITES from the SITES environment variable, or uses config/sites.example.json.
 * Paste the output into the site's "models" array.
 */

import { loadSites, getSite } from '../src/config.js';
import { fetchCategory } from '../src/lib/catalog.js';
import { createMessages } from '../src/messages.js';
import { modelNamesFromProducts } from '../src/lib/model-names.js';

const [siteId, ...slugs] = process.argv.slice(2);
if (!siteId || !slugs.length) {
  console.error('Usage: node scripts/build-models.js <site-id> <category-slug> [<category-slug> ...]');
  process.exit(1);
}

const site = getSite(loadSites(process.env), siteId);
if (!site) {
  console.error(`Unknown site: ${siteId}`);
  process.exit(1);
}

const messages = createMessages(process.env);
const products = [];
for (const slug of slugs) {
  const result = await fetchCategory(site, slug, { limit: 40 }, messages);
  products.push(...result.products);
  // Be gentle with the store.
  await new Promise((r) => setTimeout(r, 4000));
}
console.log(JSON.stringify(modelNamesFromProducts(products, site.locale)));
