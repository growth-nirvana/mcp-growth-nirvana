---
title: Call a platform's live API
description: Live, policy-checked calls to Google Ads, Meta, TikTok, Microsoft Ads, GA4, LinkedIn, HubSpot and other connected platforms through a connector's own sign-in, with tested examples and limits.
---

# Call a platform's live API

Use the warehouse first; call the platform when you need fresher data, something not synced, or to check a warehouse number against the source.

## How

`run_platform_request(account_id, platform, method, path, connectorId | datasetId, query?, body?, accountId?, maxBytes?)` posts the request and polls until `completed` or `failed`. Prefer it over `platform_request` + `get_platform_request`.

- `connectorId` is `hotglue_{id}` or `aria_{id}` (`list_connectors`, `get_connector` -> `platform`). Or pass `datasetId` and GN picks the dataset's connector (`get_dataset_context` -> `platforms`).
- Every call is checked by GN: the connector must belong to `account_id`, the route must be allowed (mostly read-only) and the ad account must be in the connector's saved account list. Otherwise you get `account_out_of_scope` or `policy_denied`; report it, don't look for another route.
- On `completed`, check `status_code` and the vendor's error in `body` too. Retry once on a 5xx or timeout, then say what failed. `reconnect_required` means the sign-in expired: the user reconnects it.
- Scope: `read:connectors`.

## Examples

Google Ads (GAQL):

```json
{"platform": "google_ads", "connectorId": "hotglue_1795", "method": "POST",
 "path": "/customers/1234567890/googleAds:search",
 "body": {"query": "SELECT campaign.id, campaign.name, metrics.cost_micros FROM campaign WHERE segments.date DURING LAST_7_DAYS"}}
```

Meta insights:

```json
{"platform": "meta", "connectorId": "hotglue_2001", "method": "GET", "path": "/act_123456789/insights",
 "query": {"fields": "impressions,clicks,spend", "date_preset": "last_7d", "level": "campaign"}}
```

Meta ad accounts the login sees: `GET /me/adaccounts` with `fields=account_id,name,account_status,currency`. Don't request `business`; it needs a permission most tokens lack. Creative images: get_guide("meta_creatives").

GA4 report:

```json
{"platform": "google_analytics_4", "connectorId": "hotglue_208", "method": "POST",
 "path": "/properties/414689347:runReport",
 "body": {"dateRanges": [{"startDate": "7daysAgo", "endDate": "today"}],
          "dimensions": [{"name": "sessionSource"}], "metrics": [{"name": "sessions"}], "limit": 100}}
```

GA4 properties: `GET /accountSummaries`. Check a dimension/metric combination with `POST /properties/{id}:checkCompatibility`.

TikTok: the advertiser id goes in the body or query (`advertiser_id`); `get_connector` -> `platform.accounts` lists them. Send the path only; GN adds the app id and secret.

Microsoft Ads: paths start with the service (`/CampaignManagement/v13/...`, `/Reporting/v13/GenerateReport/Submit`); pass the ad account as `accountId`.

LinkedIn Ads: Rest.li paths under `/rest/`, GET only, values in `query` unencoded:

```json
{"platform": "linkedin_ads", "connectorId": "aria_91", "method": "GET", "path": "/rest/adAnalytics",
 "query": {"q": "analytics", "pivot": "CREATIVE", "timeGranularity": "DAILY",
           "dateRange": "(start:(year:2026,month:10,day:1),end:(year:2026,month:10,day:31))",
           "accounts": "List(urn:li:sponsoredAccount:507404993)",
           "fields": "impressions,clicks,costInLocalCurrency,pivotValues"}}
```

HubSpot: read-only GETs on `/crm/v3/objects/...`, properties, pipelines, owners; POST only `/crm/v3/objects/{object}/search` (its `total` is the count) and batch reads.

Others: `chatgpt_ads`, `snapchat_ads`, `linkedin_pages`, `google_business_profile`, `google_sheets`, `google_search_console`, `simplifi`, `eltoro`, `callrail`, and any Aria connector with an API. The `platform_request` tool description lists their paths.

## Images and files

Absolute URLs on a platform's media CDN (Meta `*.fbcdn.net`, LinkedIn `media.licdn.com`) are fetched without credentials and come back as `body: {content_type, byte_size, base64}`. Pass the whole URL, query string included, as `path`. Default cap 200 KB; raise `maxBytes` (up to 10485760) for large images or video.

## Answering

Say which client, connector and ad account the numbers came from, the date range and time zone, and when comparing with the warehouse, which table you compared against.
