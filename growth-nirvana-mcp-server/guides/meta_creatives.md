---
title: See Meta ad creatives
description: Get a Meta ad's copy and a full-size image of its creative (the opening frame of a video) that you can actually look at, and what to do when a video belongs to the Page.
---

# See Meta ad creatives

## Fastest: get_ad_creative_media

`get_ad_creative_media(account_id, connector_id, ad_ids: [...])` or `get_ad_creative_media(account_id, connector_id, ad_account_id: "act_…", limit: 5)`.

For each ad it returns the ad name, creative id, video_id, primary text and headline, and the creative's image at 1080×1920 (a video's opening frame) as an image you can see. It goes through the same policy-checked platform requests as `platform_request`, so the connector must belong to the account and the ad account must be in its account list. At most 10 ads per call; ask for more in further calls.

## By hand, with run_platform_request (platform `meta`)

1. **The ad and its creative:**
   `GET /{ad_id}` with `fields=id,name,account_id,creative{id,name,title,body,video_id,image_url,object_story_spec,asset_feed_spec}`.
   Primary text is `creative.body`, else `object_story_spec.link_data.message` / `video_data.message`, else `asset_feed_spec.bodies[0].text`. The headline is `creative.title`, else `link_data.name` / `video_data.title`, else `asset_feed_spec.titles[0].text`.
   Ads in an account: `GET /act_{id}/ads` with the same `fields` and `limit`.

2. **A full-size thumbnail.** `thumbnail_url` defaults to 64×64, too small to judge. Ask for the size:
   `GET /{creative_id}` with `fields=thumbnail_url&thumbnail_width=1080&thumbnail_height=1920`.

3. **Download it.** Pass the whole fbcdn URL, query string included, as `path` (no `query`), with `maxBytes: 3000000`. The result body is `{content_type, byte_size, base64}`: a 1080×1920 frame is about 175 KB. Don't trim the query string; the signature in it is required.

## Videos

The video behind a video creative belongs to the Facebook Page, not the ad account. Read it from the Page: `GET /{video_id}` with `fields=source,length,thumbnails`. `source` is a time-limited MP4 URL (downloading it can take a large `maxBytes`, up to 10 MB); `thumbnails.data` lists the Page's frames with `uri`, `width`, `height` and `is_preferred`. `get_ad_creative_media` with `include_video_source` does this per ad.

That needs the sign-in's Page permissions (`pages_read_engagement`, `pages_show_list`). A sign-in without them gets `(#10)`; the connector still syncs. Tell the user, in these words: "Sign in again and allow your Page to get video frames." They sign in again on the connection and tick the Page on Meta's consent screen. Meanwhile:
- The opening frame from step 2 is usually enough to see the ad.
- The ad account's library still has the file: `GET /act_{id}/advideos` with `fields=id,source,length` (page through `paging.next`) and match the `id`.

## Don't

- Don't rely on ad previews (`/{ad_id}/previews`): they return an iframe on business.facebook.com that you can't load or see.
- Don't use the default 64×64 thumbnail to describe a creative.
- Don't ask for `business`; most sign-ins lack that permission.
