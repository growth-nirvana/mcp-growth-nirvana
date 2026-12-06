import {
  platformRequestBody,
  platformRequestPostPath,
  pollPlatformRequestUntilTerminal,
} from "./platform-request.js";

// get_ad_creative_media: what a Meta ad says and looks like, as images the client can see.
// Every Graph call and image download goes through GN's platform_request (the same policy
// checks: the connector must belong to the account, the ad account must be in its list, and
// fbcdn downloads carry no credentials). Nothing is fetched from Meta directly.
export const MEDIA_DEFAULT_ADS = 5;
export const MEDIA_MAX_ADS = 10;
export const THUMBNAIL_WIDTH = 1080;
export const THUMBNAIL_HEIGHT = 1920;
// Per image (a 1080x1920 frame is ~175 KB) and for the whole result, so one call stays well
// inside what an MCP client accepts; ads past the budget come back without their image.
export const IMAGE_MAX_BYTES = 3_000_000;
export const RESULT_IMAGE_BUDGET_BYTES = 6_000_000;
const CONCURRENCY = 3;

export const AD_FIELDS =
  "id,name,account_id,effective_status,creative{id,name,title,body,video_id,image_url,object_story_spec,asset_feed_spec}";

class MetaCallError extends Error {}

function firstText(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return null;
}

export function creativeCopy(creative = {}) {
  const story = creative.object_story_spec || {};
  const link = story.link_data || {};
  const video = story.video_data || {};
  const feed = creative.asset_feed_spec || {};
  return {
    primary_text: firstText(creative.body, link.message, video.message, feed.bodies?.[0]?.text),
    headline: firstText(creative.title, link.name, video.title, feed.titles?.[0]?.text),
  };
}

export function creativeVideoId(creative = {}) {
  return (
    creative.video_id ||
    creative.object_story_spec?.video_data?.video_id ||
    creative.asset_feed_spec?.videos?.[0]?.video_id ||
    null
  );
}

function graphError(body) {
  const error = body?.error;
  if (!error || typeof error !== "object") return null;
  return { code: error.code ?? null, message: error.message || "Meta returned an error" };
}

// One policy-checked Graph call (or fbcdn download) through GN; returns the completed request.
// A request GN refuses (wrong account, connector, route) throws: the whole call stops there.
async function metaRequest(request, ctx, path, { query, maxBytes } = {}) {
  const args = { platform: "meta", method: "GET", path, connectorId: ctx.connectorId, query, maxBytes };
  const queued = await request("POST", platformRequestPostPath(ctx.accountId, args), {}, platformRequestBody(args), ctx.accountId);
  if (queued?.account && !ctx.account) ctx.account = queued.account;
  const platformRequestId = queued?.data?.platform_request_id;
  if (!platformRequestId) throw new Error("Missing platform_request_id in platform_request response");
  const done = await pollPlatformRequestUntilTerminal(request, {
    accountId: ctx.accountId,
    platformRequestId,
    // Every wait comes out of one budget, so the whole tool call ends inside the client's 240 s limit.
    maxWaitMs: Math.max(1, Math.min(ctx.maxWaitMs, ctx.deadline - Date.now())),
    pollIntervalMs: ctx.pollIntervalMs,
  });
  const data = done?.data || {};
  if (data.status === "failed") {
    const err = new MetaCallError(data.error_message || "The platform request failed");
    err.code = data.error_code || "platform_request_failed";
    err.reason = data.reason ?? null;
    err.reconnectRequired = data.reconnect_required === true;
    throw err;
  }
  return data;
}

function failure(error) {
  return { code: error.code || "error", message: error.message, reconnect_required: error.reconnectRequired || undefined };
}

// A creative's video belongs to the Facebook Page: reading it (GET /{video_id}) needs the Page
// permissions (pages_read_engagement, pages_show_list), which a Meta sign-in made before they were
// asked for, or one where the Page was left unticked, hasn't got. Meta answers (#10).
export const PAGE_SIGN_IN_LINE = "Sign in again and allow your Page to get video frames.";
export const VIDEO_FIELDS = "source,length,thumbnails";

function videoThumbnails(body) {
  const list = Array.isArray(body?.thumbnails?.data) ? body.thumbnails.data : Array.isArray(body?.thumbnails) ? body.thumbnails : [];
  return list
    .filter((thumb) => thumb && thumb.uri)
    .map((thumb) => ({ uri: thumb.uri, width: thumb.width ?? null, height: thumb.height ?? null, is_preferred: thumb.is_preferred === true }));
}

// The Page's video: its MP4 source and thumbnails. When the sign-in can't read the Page
// (#10), page_denied with the one line to tell the user, and the source from the ad account's
// library when it is there (that needs no Page permission, but has no Page thumbnails).
async function videoSource(request, ctx, videoId, adAccountId) {
  const result = await metaRequest(request, ctx, `/${videoId}`, { query: { fields: VIDEO_FIELDS } });
  const error = graphError(result.body);
  if (!error) {
    return { source: result.body?.source ?? null, length: result.body?.length ?? null, thumbnails: videoThumbnails(result.body) };
  }
  if (Number(error.code) !== 10) return { error: { code: `meta_${error.code}`, message: error.message } };
  if (!adAccountId) return { pageDenied: true };
  const library = await metaRequest(request, ctx, `/act_${adAccountId}/advideos`, {
    query: { fields: "id,source,length", limit: 100 },
  });
  const match = Array.isArray(library.body?.data) ? library.body.data.find((video) => String(video.id) === String(videoId)) : null;
  return { pageDenied: true, source: match?.source ?? null, length: match?.length ?? null };
}

async function describeAd(request, ctx, ad) {
  const creative = ad.creative || null;
  const entry = {
    ad_id: String(ad.id),
    ad_name: ad.name ?? null,
    ad_account_id: ad.account_id ? String(ad.account_id) : null,
    effective_status: ad.effective_status ?? null,
    creative_id: creative?.id ? String(creative.id) : null,
    video_id: creativeVideoId(creative || {}),
    ...creativeCopy(creative || {}),
    image: null,
    notes: [],
  };
  if (!creative?.id) {
    entry.notes.push("This ad has no creative this sign-in can read.");
    return { entry, image: null };
  }

  let image = null;
  const thumb = await metaRequest(request, ctx, `/${creative.id}`, {
    query: { fields: "thumbnail_url", thumbnail_width: THUMBNAIL_WIDTH, thumbnail_height: THUMBNAIL_HEIGHT },
  });
  const thumbError = graphError(thumb.body);
  const thumbnailUrl = thumb.body?.thumbnail_url || null;
  if (thumbError) {
    entry.notes.push(`The creative's thumbnail failed: (#${thumbError.code}) ${thumbError.message}`);
  } else if (!thumbnailUrl) {
    entry.notes.push("Meta returned no thumbnail_url for this creative.");
  } else {
    entry.thumbnail_url = thumbnailUrl;
    // The whole fbcdn URL, query string and signature included, is the path.
    const download = await metaRequest(request, ctx, thumbnailUrl, { maxBytes: IMAGE_MAX_BYTES });
    const body = download.body || {};
    if (Number(download.status_code) >= 400 || !body.base64) {
      entry.notes.push(`The image download returned status ${download.status_code ?? "unknown"} without an image.`);
    } else {
      const bytes = Number(body.byte_size) || Math.floor((body.base64.length * 3) / 4);
      if (ctx.imageBytes + bytes > RESULT_IMAGE_BUDGET_BYTES) {
        entry.notes.push("Image left out to keep this result small; ask for this ad again on its own.");
      } else {
        ctx.imageBytes += bytes;
        const mimeType = body.content_type || "image/jpeg";
        entry.image = { mime_type: mimeType, byte_size: bytes, width: THUMBNAIL_WIDTH, height: THUMBNAIL_HEIGHT };
        image = { type: "image", data: body.base64, mimeType };
      }
    }
  }

  if (ctx.includeVideoSource && entry.video_id) {
    const video = await videoSource(request, ctx, entry.video_id, entry.ad_account_id);
    if (video.source) entry.video_source = video.source;
    if (video.length) entry.video_length_seconds = video.length;
    if (video.thumbnails?.length) entry.video_thumbnails = video.thumbnails;
    if (video.pageDenied) entry.video_error = PAGE_SIGN_IN_LINE;
    if (video.error) entry.notes.push(`The video lookup failed: ${video.error.message}`);
  }
  return { entry, image };
}

async function mapLimited(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export function normalizeAdAccountId(value) {
  return String(value).trim().replace(/^act_/i, "");
}

// The whole get_ad_creative_media call, all platform requests together.
const MEDIA_TIME_BUDGET_MS = 180_000;

// Returns an MCP tool result: per ad, a JSON text block followed by its image block.
export async function getAdCreativeMedia(request, args, { accountId, maxWaitMs = 60_000, pollIntervalMs = 500 } = {}) {
  const ctx = {
    accountId,
    connectorId: String(args.connector_id),
    maxWaitMs,
    deadline: Date.now() + MEDIA_TIME_BUDGET_MS,
    pollIntervalMs,
    includeVideoSource: args.include_video_source === true,
    imageBytes: 0,
    account: null,
  };
  const limit = Math.min(Math.max(Number(args.limit) || MEDIA_DEFAULT_ADS, 1), MEDIA_MAX_ADS);

  let ads = [];
  const missing = [];
  if (Array.isArray(args.ad_ids) && args.ad_ids.length > 0) {
    const ids = [...new Set(args.ad_ids.map(String))].slice(0, MEDIA_MAX_ADS);
    const fetched = await mapLimited(ids, CONCURRENCY, async (id) => {
      const result = await metaRequest(request, ctx, `/${id}`, { query: { fields: AD_FIELDS } });
      const error = graphError(result.body);
      if (error) {
        missing.push({ ad_id: id, error: `(#${error.code}) ${error.message}` });
        return null;
      }
      return result.body;
    });
    ads = fetched.filter(Boolean);
  } else {
    const adAccountId = normalizeAdAccountId(args.ad_account_id);
    const query = { fields: AD_FIELDS, limit };
    if (Array.isArray(args.effective_status) && args.effective_status.length > 0) {
      query.effective_status = JSON.stringify(args.effective_status);
    }
    const result = await metaRequest(request, ctx, `/act_${adAccountId}/ads`, { query });
    const error = graphError(result.body);
    if (error) {
      const err = new MetaCallError(`Meta refused the ad list for act_${adAccountId}: (#${error.code}) ${error.message}`);
      err.code = `meta_${error.code}`;
      throw err;
    }
    ads = (Array.isArray(result.body?.data) ? result.body.data : []).slice(0, limit);
  }

  const described = await mapLimited(ads, CONCURRENCY, async (ad) => {
    try {
      return await describeAd(request, ctx, ad);
    } catch (error) {
      if (!(error instanceof MetaCallError)) throw error;
      return { entry: { ad_id: String(ad.id), ad_name: ad.name ?? null, error: failure(error) }, image: null };
    }
  });

  const summary = {
    account: ctx.account,
    data: {
      connector_id: ctx.connectorId,
      thumbnail_size: `${THUMBNAIL_WIDTH}x${THUMBNAIL_HEIGHT}`,
      ads: described.map(({ entry }) => entry),
      not_found: missing,
    },
    errors: [],
  };
  const content = [{ type: "text", text: JSON.stringify(summary, null, 2) }];
  for (const { entry, image } of described) {
    if (!image) continue;
    content.push({ type: "text", text: `Ad ${entry.ad_id}${entry.ad_name ? ` "${entry.ad_name}"` : ""}: creative ${entry.creative_id}, ${THUMBNAIL_WIDTH}x${THUMBNAIL_HEIGHT}` });
    content.push(image);
  }
  return { structuredContent: summary, content };
}

export { MetaCallError };
