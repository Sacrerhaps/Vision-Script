/**
 * Cloudflare Worker entry.
 *
 *   GET  /healthz      liveness check, needs no secret
 *   POST /api/vision   image, share or voice note lookup for one contact
 *   POST /api/catalog  category listing
 */

import { handleVision } from './handlers/vision.js';
import { handleCatalog } from './handlers/catalog.js';
import { jsonResponse } from './lib/http.js';

export { ContactLock } from './contact-lock.js';

const ROUTES = {
  '/api/vision': handleVision,
  '/api/catalog': handleCatalog,
};

export default {
  async fetch(request, env) {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return jsonResponse(400, { ok: false, error: 'Invalid request URL.' });
    }

    if (url.pathname === '/' || url.pathname === '/healthz') {
      return jsonResponse(200, { ok: true, service: 'vision-script' });
    }

    const handler = ROUTES[url.pathname];
    if (!handler) return jsonResponse(404, { ok: false, error: 'Not found.' });

    try {
      return await handler(request, env);
    } catch (err) {
      console.error('worker', String(err?.message || err));
      return jsonResponse(500, { ok: false, error: 'Internal error.' });
    }
  },
};
