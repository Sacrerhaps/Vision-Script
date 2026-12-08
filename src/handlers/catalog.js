import crypto from 'node:crypto';
import { constantTimeEqual, jsonResponse, readJson } from '../lib/http.js';
import { fetchCategory, isValidSlug } from '../lib/catalog.js';
import { loadSites, getSite } from '../config.js';
import { createMessages } from '../messages.js';

/**
 * Called from the "API request" block of a SendPulse flow.
 * Body:     { category: "office-chairs", keyword?: "grey", limit?: 8, site? }
 * Response: { ok, category, total, products: [{ name, price, url }], text }
 * Protected by a shared secret, like the vision endpoint.
 */
export async function handleCatalog(request, env) {
  const trace = crypto.randomUUID();

  if (request.method !== 'POST') return jsonResponse(405, { ok: false, error: 'Only POST is accepted.' });
  if (!env.BRIDGE_SECRET) {
    console.error(trace, 'BRIDGE_SECRET is not set');
    return jsonResponse(500, { ok: false, trace });
  }
  if (!constantTimeEqual(request.headers.get('x-bridge-secret'), env.BRIDGE_SECRET)) {
    return jsonResponse(401, { ok: false, error: 'Unauthorized.' });
  }

  try {
    const body = await readJson(request);
    const category = String(body.category || '').trim();
    if (!isValidSlug(category)) {
      return jsonResponse(400, { ok: false, error: 'A valid category slug is required.' });
    }
    const site = getSite(loadSites(env), body.site);
    if (!site) return jsonResponse(400, { ok: false, error: 'Invalid site.' });

    const result = await fetchCategory(site, category, { keyword: body.keyword, limit: body.limit }, createMessages(env));
    return jsonResponse(200, { ok: true, ...result });
  } catch (err) {
    console.error(trace, 'catalog', String(err?.message || err));
    return jsonResponse(200, { ok: false, error: 'The catalog could not be fetched right now.', trace });
  }
}
