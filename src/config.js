import exampleSites from '../config/sites.example.json' with { type: 'json' };

const DEFAULTS = {
  locale: 'en',
  language: '',
  domain: 'products',
  productTypes: ['product'],
  shapeWords: ['round', 'square', 'oval', 'circle', 'rectangle', 'triangle', 'ellipse'],
  productWords: [
    'chair', 'chairs', 'armchair', 'desk', 'desks', 'table', 'tables', 'sofa', 'sofas', 'couch',
    'cabinet', 'stool', 'bench', 'workstation', 'set', 'series', 'model', 'models', 'office',
    'meeting', 'executive', 'visitor', 'guest', 'waiting',
  ],
  weakNames: [],
  captionStopwords: [
    'new', 'now', 'all', 'every', 'the', 'and', 'for', 'with', 'collection', 'series', 'model',
    'modern', 'office', 'furniture', 'chair', 'desk', 'table', 'sofa',
  ],
};

/**
 * Reads the store configuration. env.SITES can be an object (a wrangler
 * [vars.SITES] table) or a JSON string. Without it, the bundled example
 * configuration is used. The first site is the default.
 */
export function loadSites(env = {}) {
  let raw = env.SITES;
  if (typeof raw === 'string' && raw.trim()) raw = JSON.parse(raw);
  if (!raw || typeof raw !== 'object') raw = exampleSites;

  const sites = new Map();
  for (const [id, cfg] of Object.entries(raw)) sites.set(id, normalizeSite(id, cfg));
  if (!sites.size) throw new Error('SITES has no entries.');
  return { sites, defaultId: sites.keys().next().value };
}

export function getSite(config, id) {
  if (!id) return config.sites.get(config.defaultId);
  return config.sites.get(id) ?? null;
}

function normalizeSite(id, cfg) {
  if (!cfg || typeof cfg !== 'object') throw new Error(`Site "${id}" is not an object.`);
  if (!cfg.brand) throw new Error(`Site "${id}" needs a brand.`);
  const catalog = cfg.catalog ?? {};
  let base;
  try {
    base = new URL(catalog.baseUrl);
  } catch {
    throw new Error(`Site "${id}" needs catalog.baseUrl.`);
  }
  if (base.protocol !== 'https:') throw new Error(`Site "${id}" catalog.baseUrl must use https.`);

  const set = (key) => new Set((cfg[key] ?? DEFAULTS[key] ?? []).map((w) => String(w).toLowerCase()));
  return {
    id,
    brand: String(cfg.brand),
    domain: cfg.domain ?? DEFAULTS.domain,
    locale: cfg.locale ?? DEFAULTS.locale,
    language: cfg.language ?? DEFAULTS.language,
    productTypes: cfg.productTypes ?? DEFAULTS.productTypes,
    models: set('models'),
    weakNames: set('weakNames'),
    productWords: set('productWords'),
    shapeWords: set('shapeWords'),
    captionStopwords: set('captionStopwords'),
    catalog: {
      type: catalog.type ?? 'html',
      origin: base.origin,
      baseUrl: base.origin,
      categoryPath: catalog.categoryPath ?? '/{slug}',
      searchPath: catalog.searchPath ?? '/search?q={query}',
      priceClass: catalog.priceClass ?? 'price',
      currency: catalog.currency ?? '',
    },
  };
}
