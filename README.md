# Vision Script

A Cloudflare Worker that sits between SendPulse chatbot flows and a vision model. When a customer sends a photo, shares an Instagram post or sends a voice note, the flow calls this Worker. The Worker works out which product the customer means, checks it against the store catalog, and writes the result into a contact variable that the flow's AI step reads.

It works for Instagram, Telegram, WhatsApp and Facebook flows in SendPulse.

CI: [![tests](https://github.com/Sacrerhaps/Vision-Script/actions/workflows/ci.yml/badge.svg)](https://github.com/Sacrerhaps/Vision-Script/actions/workflows/ci.yml)

## Why it exists

Customers rarely type a product name. They send a photo of a chair, a screenshot of an ad, a post they found on Instagram, or a voice note. A chatbot flow on its own sees an empty text message and cannot answer. On Instagram, a shared post arrives with no text at all, so the flow looks like nothing was sent.

The Worker reads what the flow cannot: the attachment, the post caption, the audio. It turns that into plain text plus real product links from the store, so the AI step can answer with a link instead of a guess.

## Run and deploy

Requirements: Node 22 or newer, a Cloudflare account, a SendPulse account with API access, an OpenAI API key. A Telegram bot token is needed only for Telegram flows.

```
npm install
cp .dev.vars.example .dev.vars     # fill in the values
cp wrangler.toml.example wrangler.toml
npm run dev
npm test
```

To deploy:

```
npx wrangler secret put BRIDGE_SECRET
npx wrangler secret put SENDPULSE_ID
npx wrangler secret put SENDPULSE_SECRET
npx wrangler secret put OPENAI_API_KEY
npx wrangler secret put TELEGRAM_BOT_TOKEN
npm run deploy
```

`GET /healthz` returns `{"ok":true,"service":"vision-script"}` and needs no secret. Use it to check a deployment.

### Connecting a SendPulse flow

Add an "API request" block to the flow, before the AI step.

- Method: POST
- URL: `https://<your-worker>/api/vision`
- Header: `x-bridge-secret: <BRIDGE_SECRET>`
- Body:

```json
{
  "contact_id": "{{contact_id}}",
  "channel": "instagram",
  "site": "shop",
  "debounce_ms": 4000
}
```

`channel` is one of `telegram`, `instagram`, `facebook`, `whatsapp`. `site` is optional and picks an entry from the site configuration. `message_id` is optional.

The Worker writes the result into the contact variable `image_description`. Create that variable in SendPulse, then reference it in the AI step prompt. The response body also carries a `continue` field. Put a filter after the block that stops the flow when `continue` is `"0"`.

Response fields:

```
ok          false if something failed; the flow can still continue
continue    "1" to go on, "0" if a newer message took over (debounce)
has_image   true for an image or a shared post
kind        "ig_share", "ig_share_context" or "voice" when one of those applied
summary     the text that was written to the variable
detail      structured image description (images only)
trace       id that matches a line in the Worker log when ok is false
```

`POST /api/catalog` takes `{ "category": "office-chairs", "keyword": "grey", "limit": 8 }` and returns a product list for a category page, with a ready plain-text version in `text`. It uses the same secret header.

## How it works

Request flow for `/api/vision`:

1. Check the `x-bridge-secret` header against `BRIDGE_SECRET` with a constant-time comparison.
2. If `debounce_ms` is set and no `message_id` is sent, take a ticket for the contact and wait. After the wait, stop if a newer message arrived or a newer run took a later ticket.
3. Read the latest messages for the contact from SendPulse.
4. If the message is an Instagram post or reel, use its caption. The image is not downloaded.
5. Otherwise, if it has a voice note, download it and transcribe it, then treat the text like a typed message.
6. Otherwise, if it has an image, download it, ask the vision model for a structured description, and read any model name written in the image.
7. Look the model name up in the store catalog. Matching product pages and prices are added to the summary.
8. Write the summary to the contact variable and return it.

If a step fails, the variable is overwritten with a neutral message so a stale description from an earlier photo does not stay in the flow.

A text-only message is also checked: if it names a model from the site configuration, the matching catalog entries are attached. A text message that follows a shared post within 15 minutes keeps the post as context.

### The contact lock

Each flow run for a contact takes a ticket from a counter. After the debounce wait, a run continues only if its ticket is still the newest. Message ids cannot do this job, because two messages can arrive in the same second.

On Workers, requests can land on different instances, so a counter in memory is not shared. The counter lives in a Durable Object named `ContactLock`, one object per contact and channel. Without the binding (local Node runs, tests) an in-memory lock is used.

### Matching

Model names come from the `models` list of a site. Only names written exactly are matched. Spelling mistakes are left to the AI step.

Some model names are also everyday words. Put those in `weakNames`. A weak name counts only when a product word (chair, desk, set and so on) is next to it. Other names count when the message is four words or fewer, or when the name has five or more letters. Shape words such as "round" or "oval" never count.

For post captions, names in the dictionary come first. Capitalized words that are not stopwords follow, because captions usually start with a slogan.

`npm run build:models -- shop office-chairs` fetches category pages and prints a `models` list built from product names, so the list does not have to be typed by hand.

### Safety

- Media URLs come from chat messages, so they are not fetched as given. The scheme must be https and the host must be on an allowlist: SendPulse media storage, the Meta CDNs used by Instagram, and S3 buckets. Loopback, private and link-local addresses are not on the list. Redirects are rejected, downloads time out, are limited in size (5 MB for images, 15 MB for audio) and must have an expected content type.
- Catalog requests go only to the https origin configured for the site. Category slugs and search words are validated before they are put in a URL.
- Text from the model, the caption and the transcript is stripped of control characters and `{{ }}`, because it ends up in a flow variable.
- The vision prompt tells the model that text inside an image is data and not an instruction.
- The Telegram file URL contains the bot token. It is never logged or put in an error.
- Error details are not returned to the caller. The response carries a `trace` id that matches a log line.

## Configuration

Secrets, set with `wrangler secret put` or in `.dev.vars` for local runs:

```
BRIDGE_SECRET        shared secret the flow sends in x-bridge-secret
SENDPULSE_ID         SendPulse API id
SENDPULSE_SECRET     SendPulse API secret
OPENAI_API_KEY       used for vision and transcription
TELEGRAM_BOT_TOKEN   only for Telegram flows
AI_GATEWAY_API_KEY   optional; if set, vision calls go to the AI gateway instead of OpenAI
```

Plain variables:

```
VISION_MODEL         default gpt-4.1-mini (openai/gpt-4.1-mini on the gateway)
TRANSCRIBE_MODEL     default gpt-4o-transcribe
CONTACT_VARIABLE     default image_description
SITES                store configuration, see below
MESSAGES             JSON object with text overrides, see below
```

### Stores

`SITES` is an object with one entry per store. The first entry is the default for requests that do not send `site`. If `SITES` is not set, `config/sites.example.json` is used, which describes a fictional store on example.com. In `wrangler.toml` it can be written as `[vars.SITES.<id>]` tables, as in `wrangler.toml.example`, or as a JSON string.

```
brand              store name, used in prompts
domain             what the store sells, used in prompts ("office furniture")
locale             locale for lower-casing, default "en"
language           ISO 639-1 code passed to transcription, optional
productTypes       values the model may use for product_type
models             model names, lower case
weakNames          model names that are also everyday words
productWords       words that strengthen a model name next to them
shapeWords         words that never count as models
captionStopwords   capitalized words to skip in post captions
catalog.type       "html" or "woocommerce"
catalog.baseUrl    https origin of the store
catalog.categoryPath, searchPath   path templates with {slug} and {query} (html)
catalog.priceClass CSS class of the sale price element (html)
catalog.currency   text that follows the price, for example USD (html)
```

The `html` type reads product cards: an `<a>` with an `href` on the store origin and a `title`, followed within 700 characters by an element with the price class. The `woocommerce` type calls the public Store API product search and returns names and links, without prices.

### Messages

All texts the Worker writes are in `src/messages.js`, in English. Most of them are instructions to the AI step. Replace any of them by setting `MESSAGES` to a JSON object with the same keys. `examples/messages.tr.json` is a complete Turkish set. Keep the `{placeholders}` and keep the JSON field names in `visionSchema`, because the parser reads them.

## Limits

- Debounce is capped at 8 seconds. The run holds a Worker request open during the wait.
- The HTML catalog parser is pattern based. A store whose cards do not match the shape above needs a change in `parseProducts`.
- A card without a price can pick up the price of the next card if it is within 700 characters.
- Instagram image URLs are short-lived and sometimes need a token, so shared posts are matched by caption only.
- Model name matching is exact. A misspelled name falls through to the AI step.
- The in-memory lock does not work across instances. Use the Durable Object on Workers.
- Only the newest incoming message, or the one with the given `message_id`, is looked at. Images older than three minutes are ignored when no `message_id` is sent.

## License

MIT
