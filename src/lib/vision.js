const OPENAI_API = 'https://api.openai.com/v1/chat/completions';
const GATEWAY_API = 'https://ai-gateway.vercel.sh/v1/chat/completions';
const TIMEOUT_MS = 30000;
const MAX_FIELD = 300;

export const DEFAULT_MODEL = 'gpt-4.1-mini';

/**
 * Picks the provider and model from the environment. If a gateway key is set
 * it wins. Both speak the OpenAI chat schema, so the request body is the same.
 */
export function resolveProvider(env = {}) {
  if (env.AI_GATEWAY_API_KEY) {
    return {
      apiKey: env.AI_GATEWAY_API_KEY,
      endpoint: GATEWAY_API,
      model: env.VISION_MODEL || `openai/${DEFAULT_MODEL}`,
    };
  }
  return {
    apiKey: env.OPENAI_API_KEY,
    endpoint: OPENAI_API,
    model: env.VISION_MODEL || DEFAULT_MODEL,
  };
}

/**
 * Describes an image as structured data. If the model output is broken, the
 * raw text is not passed on. An empty description is returned and the caller
 * treats it as "could not read".
 */
export async function describeImage(provider, dataUri, { system, schema }) {
  const { apiKey, model, endpoint } = provider;
  if (!apiKey) throw new Error('No API key is set for the vision provider.');

  const body = { model, ...generationSettings(model) };
  // The gateway rejects response_format. There the JSON format relies on the prompt,
  // and the parser below is tolerant.
  if (endpoint === OPENAI_API) body.response_format = { type: 'json_object' };

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    body: JSON.stringify({
      ...body,
      messages: [
        { role: 'system', content: system },
        {
          role: 'user',
          content: [
            { type: 'text', text: schema },
            // Small product names in screenshots are not readable at low detail.
            { type: 'image_url', image_url: { url: dataUri, detail: 'high' } },
          ],
        },
      ],
    }),
  });

  const reply = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Vision call failed (HTTP ${res.status}): ${reply?.error?.message ?? ''}`);
  }

  const choice = reply.choices?.[0];
  // Truncated output can look like valid JSON and still be incomplete.
  if (choice?.finish_reason === 'length') return normalize({});

  try {
    const raw = (choice?.message?.content ?? '')
      .replace(/^\s*```(?:json)?\s*/i, '')
      .replace(/\s*```\s*$/, '');
    return normalize(JSON.parse(raw));
  } catch {
    return normalize({});
  }
}

/**
 * Newer OpenAI models reject max_tokens and custom temperature. Their
 * reasoning tokens count against the budget, so the cap is higher.
 */
export function generationSettings(model) {
  const older = /(^|\/)(gpt-4|gpt-3)/i.test(String(model));
  return older ? { max_tokens: 700, temperature: 0.2 } : { max_completion_tokens: 2000 };
}

function normalize(o) {
  const g = o && typeof o === 'object' ? o : {};
  const media = ['photo', 'drawing', 'render', 'catalog', 'screenshot'];
  return {
    description: clean(g.description),
    medium: media.includes(g.medium) ? g.medium : 'unknown',
    product_type: clean(g.product_type) || 'unknown',
    subtype: clean(g.subtype),
    color: clean(g.color),
    visible_text: clean(g.visible_text),
    model_name: clean(g.model_name).slice(0, 40),
    damage: g.damage === true,
    confidence: ['high', 'medium', 'low'].includes(g.confidence) ? g.confidence : 'low',
  };
}

/** The output is used as a flow variable, so template markers and control characters become plain data. */
function clean(v) {
  if (typeof v !== 'string') return '';
  return v
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\{\{|\}\}/g, '')
    .trim()
    .slice(0, MAX_FIELD);
}

/** One readable summary for a single flow variable. */
export function toSummary(d, messages) {
  // Unreadable or unknown type: give the AI step a clear "do not invent" instruction.
  // A passive description such as "blue abstract pattern" gets ignored and the model invents a product.
  const noProduct = messages.t('noProduct');
  if (!d.description) return messages.t('imageUnreadable', { noProduct });
  if (d.product_type === 'unknown' && !d.model_name) return `${d.description} ${noProduct}`;

  const parts = [d.description];
  const mediumName = {
    drawing: messages.t('mediumDrawing'),
    render: messages.t('mediumRender'),
    catalog: messages.t('mediumCatalog'),
    screenshot: messages.t('mediumScreenshot'),
  };
  if (mediumName[d.medium]) parts.push(messages.t('notPhoto', { medium: mediumName[d.medium] }));
  if (d.subtype) parts.push(messages.t('labelSubtype', { value: d.subtype }));
  if (d.color) parts.push(messages.t('labelColor', { value: d.color }));
  if (d.model_name) parts.push(messages.t('labelModel', { value: d.model_name }));
  else if (d.visible_text) parts.push(messages.t('labelText', { value: d.visible_text }));
  if (d.damage) parts.push(messages.t('damage'));
  if (d.confidence === 'low') parts.push(messages.t('lowConfidence'));
  return parts.join(' ');
}
