/**
 * Instagram shared posts.
 *
 * When a customer shares a post or reel into a DM, the SendPulse messages API
 * returns an attachment like:
 *   data.attachments[0] = {
 *     type: "ig_post" | "ig_reel" | "story_mention" | ...,
 *     payload: {
 *       url:   CDN image URL (ig_post) or permalink (ig_reel),
 *       title: the full caption of the post,
 *       ig_post_media_id / reel_video_id / story_media_id
 *     }
 *   }
 *
 * The caption is the main signal. The no-code AI step of a flow only sees the
 * message text, which is empty for a share, so it looks as if nothing arrived.
 * The CDN URL is time-limited and may need a token, so the image is not
 * downloaded.
 */

const SHARE_TYPES = /^(ig_post|ig_reel|share|media_share|story_mention|story)$/i;

/** Extracts an Instagram share from a message, or null. */
export function extractIgShare(message) {
  const d = message?.data ?? message?.channel_data?.message ?? message ?? {};
  if (!Array.isArray(d.attachments)) return null;
  const attachment = d.attachments.find((a) => a && SHARE_TYPES.test(String(a.type || '')));
  if (!attachment) return null;

  const p = attachment.payload || {};
  const url = typeof p.url === 'string' ? p.url : '';
  const isPermalink = /instagram\.com\/(p|reel|tv)\//i.test(url);

  return {
    kind: String(attachment.type),
    caption: typeof p.title === 'string' ? p.title.trim() : '',
    mediaUrl: isPermalink ? '' : url,
    permalink: isPermalink ? url : (typeof p.permalink === 'string' ? p.permalink : ''),
    mediaId: p.ig_post_media_id || p.reel_video_id || p.story_media_id || null,
  };
}

/**
 * Text for the AI step. The bridge does not parse the product name out of the
 * caption, because its position varies. It passes the caption on instead.
 * Control characters and {{ }} are removed since the text goes into a variable.
 */
export function shareSummary(share, messages) {
  if (!share) return null;
  const caption = (share.caption || '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\{\{|\}\}/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);

  if (!caption) return messages.t('shareNoCaption');
  return messages.t('shareSummary', { caption });
}
