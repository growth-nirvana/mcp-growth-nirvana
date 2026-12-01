import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.js";
import { creativeCopy, creativeVideoId, getAdCreativeMedia, MEDIA_MAX_ADS, PAGE_SIGN_IN_LINE } from "../src/meta-creatives.js";

const BASE = "https://example.com/api/v1/mcp";
const FBCDN = "https://scontent-iad3-1.xx.fbcdn.net/v/t45.1600-4/frame.jpg?stp=dst-jpg&_nc_sid=abc&oh=sig&oe=6799";
const IMAGE_B64 = Buffer.from("fake-jpeg-bytes").toString("base64");

function response(status, payload, headers = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => lower[name.toLowerCase()] ?? null },
    async text() {
      return JSON.stringify(payload);
    },
  };
}

const ACCOUNT_HEADERS = { "X-GN-Account-Id": "101", "X-GN-Account-Name": "Songscription" };

// A fake GN: every Meta call is a queued platform_request that completes with `meta(path, query)`.
// Records each queued request so tests can check what went to Meta and through which route.
function mockGn(meta, { refuse } = {}) {
  const queued = new Map();
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    assert.ok(url.startsWith(BASE), `every call goes to GN, not ${url}`);
    if (init.method === "POST" && /\/accounts\/[^/]+\/platform_request$/.test(url)) {
      const request = JSON.parse(init.body).platformRequest;
      seen.push({ url, ...request });
      if (refuse) return response(refuse.status, { data: null, errors: [{ code: refuse.code, message: refuse.message }] });
      const id = `00000000-0000-4000-8000-${String(queued.size).padStart(12, "0")}`;
      queued.set(id, request);
      return response(202, { data: { platform_request_id: id, status: "queued" }, errors: [] }, ACCOUNT_HEADERS);
    }
    const poll = url.match(/\/platform_requests\/([0-9a-f-]+)/);
    if (poll) {
      const request = queued.get(poll[1]);
      const answer = meta(request.path, request.query || {}, request);
      return response(200, { data: { platform_request_id: poll[1], ...answer }, errors: [] }, ACCOUNT_HEADERS);
    }
    throw new Error(`unexpected ${init.method} ${url}`);
  };
  return seen;
}

const ok = (body, status_code = 200) => ({ status: "completed", status_code, body });

function songscriptionMeta(path, query) {
  if (path === "/120200000000001") {
    return ok({
      id: "120200000000001",
      name: "TOF - Piano video",
      account_id: "555",
      creative: {
        id: "900001",
        object_story_spec: { video_data: { video_id: "777", message: "Turn any song into sheet music", title: "Try it free" } },
      },
    });
  }
  if (path === "/900001") {
    assert.deepEqual(query, { fields: "thumbnail_url", thumbnail_width: 1080, thumbnail_height: 1920 });
    return ok({ id: "900001", thumbnail_url: FBCDN });
  }
  if (path === FBCDN) return ok({ content_type: "image/jpeg", byte_size: 178_176, base64: IMAGE_B64 });
  if (path === "/777") {
    return ok({ error: { code: 10, message: "(#10) Application does not have permission for this action", type: "OAuthException" } }, 400);
  }
  if (path === "/act_555/advideos") return ok({ data: [{ id: "777", source: "https://video.xx.fbcdn.net/v/777.mp4?sig=1", length: 15.2 }] });
  throw new Error(`unexpected Meta path ${path}`);
}

function tool() {
  return createServer({ baseUrl: BASE, apiKey: "secret", timeoutMs: 1000, maxRetries: 0 })._registeredTools.get_ad_creative_media;
}

test("returns the ad's copy and its 1080x1920 frame as image content", async () => {
  const seen = mockGn(songscriptionMeta);
  const result = await tool().handler({ account_id: "101", connector_id: "aria_101", ad_ids: ["120200000000001"] });

  assert.equal(result.isError, undefined);
  const ad = result.structuredContent.data.ads[0];
  assert.deepEqual(
    { ...ad, notes: undefined },
    {
      ad_id: "120200000000001",
      ad_name: "TOF - Piano video",
      ad_account_id: "555",
      effective_status: null,
      creative_id: "900001",
      video_id: "777",
      primary_text: "Turn any song into sheet music",
      headline: "Try it free",
      thumbnail_url: FBCDN,
      image: { mime_type: "image/jpeg", byte_size: 178_176, width: 1080, height: 1920 },
      notes: undefined,
    },
  );
  assert.deepEqual(result.structuredContent.account, { id: 101, name: "Songscription" });

  const image = result.content.find((block) => block.type === "image");
  assert.deepEqual(image, { type: "image", data: IMAGE_B64, mimeType: "image/jpeg" });
  assert.doesNotMatch(result.content[0].text, new RegExp(IMAGE_B64), "base64 stays out of the JSON summary");

  // Thumbnail sizing, then the download with the whole signed URL as path (no query of its own).
  const thumb = seen.find((request) => request.path === "/900001");
  assert.equal(thumb.query.thumbnail_width, 1080);
  assert.equal(thumb.query.thumbnail_height, 1920);
  const download = seen.find((request) => request.path === FBCDN);
  assert.equal(download.query, undefined);
  assert.equal(download.maxBytes, 3_000_000);
  assert.ok(seen.every((request) => request.platform === "meta" && request.method === "GET" && request.connectorId === "aria_101"));
  assert.ok(seen.every((request) => request.url === `${BASE}/accounts/101/platform_request`));
  assert.ok(!seen.some((request) => request.path === "/777"), "no video lookup unless asked");
});

test("a Page video the sign-in can't read (#10) says to sign in again, and still finds the file in the ad account's library", async () => {
  // Songscription (aria_101, 2026-12-01): the token had ads_management, ads_read and public_profile only.
  const seen = mockGn(songscriptionMeta);
  const result = await tool().handler({ account_id: "101", connector_id: "aria_101", ad_ids: ["120200000000001"], include_video_source: true });

  const ad = result.structuredContent.data.ads[0];
  assert.equal(ad.video_error, "Sign in again and allow your Page to get video frames.");
  assert.equal(ad.video_error, PAGE_SIGN_IN_LINE);
  assert.equal(ad.video_source, "https://video.xx.fbcdn.net/v/777.mp4?sig=1");
  assert.equal(ad.video_thumbnails, undefined);
  assert.deepEqual(ad.notes, []);
  assert.deepEqual(seen.find((request) => request.path === "/777").query, { fields: "source,length,thumbnails" });
  assert.ok(result.content.some((block) => block.type === "image"), "the frame still comes back");
});

test("a sign-in with the Page permissions gets the Page video's source and thumbnails", async () => {
  const seen = mockGn((path, query) => {
    if (path === "/777") {
      return ok({
        id: "777",
        source: "https://video.xx.fbcdn.net/v/777-page.mp4?sig=2",
        length: 15.2,
        thumbnails: { data: [{ id: "t1", uri: "https://scontent.xx.fbcdn.net/v/t1.jpg", width: 1080, height: 1920, scale: 1, is_preferred: true }] },
      });
    }
    return songscriptionMeta(path, query);
  });
  const result = await tool().handler({ account_id: "101", connector_id: "aria_101", ad_ids: ["120200000000001"], include_video_source: true });

  const ad = result.structuredContent.data.ads[0];
  assert.equal(ad.video_source, "https://video.xx.fbcdn.net/v/777-page.mp4?sig=2");
  assert.equal(ad.video_length_seconds, 15.2);
  assert.deepEqual(ad.video_thumbnails, [{ uri: "https://scontent.xx.fbcdn.net/v/t1.jpg", width: 1080, height: 1920, is_preferred: true }]);
  assert.equal(ad.video_error, undefined);
  assert.ok(!seen.some((request) => request.path === "/act_555/advideos"), "no library lookup when the Page answers");
});

test("a Page video #10 with no ad account to fall back on still says to sign in again", async () => {
  mockGn((path, query) => {
    if (path === "/120200000000001") {
      return ok({ id: "120200000000001", name: "x", creative: { id: "900001", video_id: "777" } });
    }
    return songscriptionMeta(path, query);
  });
  const result = await tool().handler({ account_id: "101", connector_id: "aria_101", ad_ids: ["120200000000001"], include_video_source: true });
  const ad = result.structuredContent.data.ads[0];
  assert.equal(ad.video_error, PAGE_SIGN_IN_LINE);
  assert.equal(ad.video_source, undefined);
});

test("lists an ad account's ads with a limit and status filter", async () => {
  const seen = mockGn((path, query) => {
    if (path === "/act_555/ads") {
      assert.equal(query.limit, 2);
      assert.equal(query.effective_status, '["ACTIVE"]');
      assert.match(query.fields, /creative\{id,name,title,body,video_id/);
      return ok({
        data: [
          { id: "1", name: "Ad one", creative: { id: "11", title: "Head", body: "Body" } },
          { id: "2", name: "Ad two", creative: { id: "22", asset_feed_spec: { bodies: [{ text: "Feed body" }], titles: [{ text: "Feed title" }] } } },
        ],
      });
    }
    if (path === "/11" || path === "/22") return ok({ thumbnail_url: FBCDN });
    if (path === FBCDN) return ok({ content_type: "image/jpeg", byte_size: 100, base64: IMAGE_B64 });
    throw new Error(path);
  });
  const result = await tool().handler({ account_id: "101", connector_id: "hotglue_187", ad_account_id: "act_555", limit: 2, effective_status: ["ACTIVE"] });

  const ads = result.structuredContent.data.ads;
  assert.deepEqual(ads.map((ad) => [ad.ad_name, ad.primary_text, ad.headline]), [
    ["Ad one", "Body", "Head"],
    ["Ad two", "Feed body", "Feed title"],
  ]);
  assert.equal(result.content.filter((block) => block.type === "image").length, 2);
  assert.ok(seen.some((request) => request.path === "/act_555/ads"));
});

test("Meta errors per ad are reported, not thrown", async () => {
  mockGn((path) => {
    if (path === "/404") return ok({ error: { code: 100, message: "Unsupported get request" } }, 400);
    if (path === "/1") return ok({ id: "1", name: "No thumb", creative: { id: "11" } });
    if (path === "/11") return ok({ error: { code: 10, message: "(#10) no permission" } }, 400);
    throw new Error(path);
  });
  const result = await tool().handler({ account_id: "101", connector_id: "aria_101", ad_ids: ["404", "1"] });
  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent.data.not_found, [{ ad_id: "404", error: "(#100) Unsupported get request" }]);
  assert.match(result.structuredContent.data.ads[0].notes[0], /thumbnail failed: \(#10\)/);
  assert.equal(result.content.filter((block) => block.type === "image").length, 0);
});

test("a connector outside the caller's account is refused by GN and nothing reaches Meta", async () => {
  const seen = mockGn(() => assert.fail("no poll"), {
    refuse: { status: 404, code: "not_found", message: "Not found" },
  });
  const result = await tool().handler({ account_id: "101", connector_id: "hotglue_999", ad_ids: ["1"] });
  assert.equal(result.isError, true);
  const error = JSON.parse(result.content[0].text).error;
  assert.equal(error.status, 404);
  assert.equal(seen.length, 1);
});

test("a policy denial on the ad list (ad account not in the connector's list) is a clear error", async () => {
  mockGn((path) => {
    if (path === "/act_999/ads") return { status: "failed", error_code: "account_out_of_scope", error_message: "act_999 is not in this connector's accounts", reason: "account_out_of_scope" };
    throw new Error(path);
  });
  const result = await getAdCreativeMedia(
    async (method, path, params, body, accountId) => {
      const init = { method, body: body === undefined ? undefined : JSON.stringify(body) };
      const query = params && Object.keys(params).length ? `?${new URLSearchParams(params)}` : "";
      const res = await globalThis.fetch(`${BASE}${path}${query}`, init);
      return JSON.parse(await res.text());
    },
    { connector_id: "aria_101", ad_account_id: "999" },
    { accountId: "101", pollIntervalMs: 1 },
  ).catch((error) => error);
  assert.equal(result.code, "account_out_of_scope");
  assert.match(result.message, /not in this connector's accounts/);
});

test("the input schema caps ads per call and needs ad_ids or ad_account_id", async () => {
  assert.equal(MEDIA_MAX_ADS, 10);
  const schema = tool().inputSchema;
  assert.equal(schema.safeParse({ connector_id: "aria_1" }).success, false);
  assert.equal(schema.safeParse({ connector_id: "aria_1", ad_ids: Array.from({ length: 11 }, (_, i) => String(i + 1)) }).success, false);
  assert.equal(schema.safeParse({ connector_id: "aria_1", ad_account_id: "act_5", limit: 11 }).success, false);
  assert.equal(schema.safeParse({ connector_id: "aria_1", ad_account_id: "act_5", limit: 3 }).success, true);
});

test("copy and video id fall back through the creative's specs", () => {
  assert.deepEqual(creativeCopy({ object_story_spec: { link_data: { message: "M", name: "N" } } }), { primary_text: "M", headline: "N" });
  assert.deepEqual(creativeCopy({}), { primary_text: null, headline: null });
  assert.equal(creativeVideoId({ asset_feed_spec: { videos: [{ video_id: "9" }] } }), "9");
  assert.equal(creativeVideoId({}), null);
});
