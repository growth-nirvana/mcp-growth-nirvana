#!/usr/bin/env node
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { getConfig } from "./config.js";
import { railsGet, railsPatch, railsPost, railsPut, railsRequest, toToolError } from "./http.js";
import { sizeHintFor, sizedToolResult } from "./tool-result.js";
import {
  platformRequestBody,
  platformRequestPostPath,
  pollPlatformRequestUntilTerminal,
} from "./platform-request.js";
import {
  GENERAL_TOPICS,
  TOPIC_PATTERN,
  generalGuide,
  generalTopics,
  indexText,
  normalizeTopic,
  unknownTopicMessage,
} from "./guides.js";
import { MEDIA_DEFAULT_ADS, MEDIA_MAX_ADS, getAdCreativeMedia } from "./meta-creatives.js";
import {
  accountField,
  accountOptional,
  destructiveAnnotations,
  destructiveIdempotentAnnotations,
  idField,
  jsonObject,
  normalizeAccountId,
  readAnnotations,
  writeAnnotations,
  writeIdempotentAnnotations,
} from "./tool-common.js";
import { CONNECTION_TOOLS } from "./connection-tools.js";
import { PACKAGE_TOOLS } from "./package-tools.js";
import { TRANSFORMATION_TOOLS } from "./transformation-tools.js";
import { RESTORE_TOOLS } from "./restore-tools.js";
import { DIMENSION_TOOLS } from "./dimension-tools.js";
import { ORGANIZATION_TOOLS } from "./organization-tools.js";
import { MEMBER_TOOLS } from "./member-tools.js";
import { RUN_TOOLS } from "./run-tools.js";
import { HOTGLUE_TOOLS } from "./hotglue-tools.js";
import { USAGE_TOOLS } from "./usage-tools.js";
import { registerPrompts } from "./prompts.js";
import { isClient, normalizeProfile, toolInProfile } from "./profiles.js";

export { normalizeAccountId };

const qRequired = z.object({ q: z.string().min(1) });
const pagingFields = {
  page: z.number().int().positive().optional(),
  per_page: z.number().int().positive().optional(),
  updated_since: z.string().optional(),
};
const contextPagingFields = {
  page: z.number().int().positive().optional(),
  perPage: z.number().int().positive().optional(),
};
const reportTemplatePayload = {
  name: z.string().min(1),
  description: z.string().optional(),
  queries: z.array(jsonObject).optional(),
  sections: z.array(jsonObject).optional(),
  defaultDateWindow: jsonObject.optional(),
  brandKit: jsonObject.optional(),
  schedule: jsonObject.optional(),
};
const reportSpecPayload = {
  dataset_id: idField.optional(),
  templateId: idField.optional(),
  name: z.string().min(1).optional(),
  overrides: jsonObject.optional(),
  lastEditedBy: z.enum(["assistant", "user", "agent", "system"]).optional(),
};
// The platforms GN's platform API knows today. GN's registry is the authority (an unknown key is
// refused there), so any lowercase platform key passes here: a connector that gains an API on
// the Aria runner works from this tool without a new release.
const KNOWN_PLATFORMS = [
  "google_ads",
  "meta",
  "tiktok",
  "microsoft_ads",
  "google_analytics_4",
  "linkedin_ads",
  "hubspot",
  "chatgpt_ads",
  "snapchat_ads",
  "linkedin_pages",
  "google_business_profile",
  "google_sheets",
  "google_search_console",
  "simplifi",
  "eltoro",
  "callrail",
];
const platformEnum = z
  .string()
  .regex(/^[a-z][a-z0-9_]{1,63}$/, "a platform key such as google_ads or callrail")
  .describe(`The platform key: ${KNOWN_PLATFORMS.join(", ")}, or any other Aria connector with an API.`);
const PLATFORMS_NOTE =
  "Platforms: google_ads, meta, tiktok, microsoft_ads, google_analytics_4, linkedin_ads, hubspot, chatgpt_ads; Aria connections (aria_{id}) also snapchat_ads, linkedin_pages, google_business_profile, google_sheets, google_search_console, simplifi, eltoro and callrail (GET /v3/a.json, /v3/a/{account}/calls.json, companies, trackers, form_submissions, tags, users; paging and date_range/start_date/end_date in query), and any other Aria connector whose API the runner signs. On an Aria connection the Aria runner signs each request with the connection's own sign-in; any account that sign-in reaches works, not only the ones the connection syncs. microsoft_ads paths start with the service (/CampaignManagement/v13/..., /Reporting/v13/GenerateReport/Submit, /CustomerManagement/v13/...); pass the ad account as accountId (sent as CustomerAccountId with its CustomerId). chatgpt_ads on Aria: accountId picks the ad account's key (optional with one account).";
const LINKEDIN_PLATFORM_NOTE =
  "linkedin_ads paths are Rest.li paths under /rest/ (for example GET /rest/adAccounts/{id}/adCampaigns?q=search, or GET /rest/adAnalytics?q=analytics&pivot=CAMPAIGN&timeGranularity=DAILY&dateRange=...&accounts=List(urn%3Ali%3AsponsorAccount%3A{id})&fields=impressions,clicks,costInLocalCurrency). Media downloads from media.licdn.com need no auth; downloads are capped at 10MB. " +
  "hubspot (Hotglue hubspot-beta or Aria hubspot) is read-only on api.hubapi.com: GET /crm/v3/objects, properties, pipelines, owners, schemas, /account-info/v3/details; POST only /crm/v3/objects/{object}/search (returns total) and batch/read. " +
  "chatgpt_ads (Hotglue chatgpt-ads) paths go under /v1 on api.ads.openai.com: GET /ad_account, /ad_account/insights, /campaigns, /ad_groups, /ads; POST /conversions/insights.";
const META_PLATFORM_NOTE =
  "meta creatives: a creative's thumbnail_url defaults to 64x64; ask GET /{creative_id}?fields=thumbnail_url&thumbnail_width=1080&thumbnail_height=1920. Download an image by passing the full fbcdn URL, query string included, as path (maxBytes up to 10485760); the body comes back as {content_type, byte_size, base64}. A creative's video belongs to the Facebook Page: GET /{video_id}?fields=source,length,thumbnails needs the sign-in's Page permissions and fails with (#10) without them (tell the user: \"Sign in again and allow your Page to get video frames.\"); the ad account's GET /act_{id}/advideos (fields=id,source,length) still has the source. Ad previews return a business.facebook.com iframe you can't use; don't rely on them. get_ad_creative_media does all of this per ad; get_guide(\"meta_creatives\").";
const platformRequestFields = {
  platform: platformEnum,
  method: z.string().min(1),
  path: z.string().min(1),
  connectorId: z.string().optional(),
  datasetId: z.union([z.string(), z.number()]).optional(),
  dataset_id: z.union([z.string(), z.number()]).optional(),
  query: jsonObject.optional(),
  body: jsonObject.optional(),
  accountId: z
    .union([z.string().min(1), z.number().int()])
    .optional()
    .describe("The ad account when the platform takes it in a header: microsoft_ads (CustomerAccountId) or chatgpt_ads on Aria."),
  maxBytes: z.number().int().positive().optional(),
};

const datasetInclude = z
  .string()
  .regex(
    /^(warehouse_tables|warehouse_fields|transformation_models)(,(warehouse_tables|warehouse_fields|transformation_models))*$/,
  )
  .optional();
const tableInclude = z
  .string()
  .regex(/^(dataset|warehouse_fields)(,(dataset|warehouse_fields))*$/)
  .optional();
const fieldInclude = z
  .string()
  .regex(/^(warehouse_table|dataset)(,(warehouse_table|dataset))*$/)
  .optional();
const datasetContextPayload = z.object({
  visibility: z.enum(["hidden", "normal", "featured"]).optional(),
  priority: z.number().int().optional(),
  summary: z.string().optional(),
  contextMarkdown: z.string().optional(),
  tags: z.array(z.string()).optional(),
  primaryTables: z
    .array(
      z.object({
        name: z.string().min(1),
        reason: z.string().min(1),
      }),
    )
    .optional(),
  recommendedQuestions: z.array(z.string()).optional(),
  caveats: z.string().optional(),
  lastEditedBy: z.enum(["assistant", "user", "system"]).optional(),
});

// Query results: rows returned when the caller doesn't say, and the most it may ask for.
export const QUERY_ROW_LIMIT_MAX = 5_000;
// Platform requests: the response body GN keeps when the caller doesn't pass maxBytes (the
// platform_request media default), and how long run_platform_request waits by default and at most,
// inside the 240 s a tool call may take.
export const PLATFORM_MAX_BYTES_DEFAULT = 200_000;
export const PLATFORM_WAIT_MS_DEFAULT = 50_000;
export const PLATFORM_WAIT_MS_MAX = 200_000;

export function toToolSuccess(body, { hint } = {}) {
  const payload = {};
  // Every account-scoped result names the client account it came from (from Rails' response
  // headers, which are set only after access to that account was granted).
  if (body?.account) payload.account = body.account;
  payload.data = body?.data ?? null;
  payload.errors = Array.isArray(body?.errors) ? body.errors : [];
  if (body?.meta !== undefined) payload.meta = body.meta;
  // Sent once, as compact JSON text; shortened (meta.truncated) or refused when too large.
  return sizedToolResult(payload, { hint });
}

export const SERVER_VERSION = "1.19.0";

// The get_guide menu in the instructions and get_guide's description. The client server leaves
// out the support-only Hotglue migration guides.
const GUIDE_MENU =
  "discover (find a dataset), bundle_query (SQL), dataset_export, transform_authoring (before writing a model), report_builder and report_workflow (before a report), report_debugging (a report missing data), connections (before connecting or changing connectors), packages (All Paid Pro), undo (before reverting or restoring anything), team (accounts, members, roles), platform_requests (before live API calls), meta_creatives";
const SUPPORT_GUIDE_MENU = ", fivetran_to_hotglue, scd_to_merge";

function guideMenu(profile) {
  return isClient(profile) ? GUIDE_MENU : `${GUIDE_MENU}${SUPPORT_GUIDE_MENU}`;
}

const HOTGLUE_TOOLS_HINT = "; Hotglue: add_connector_accounts, run_connector_job, list_connector_jobs";

// The initialize instructions. The client server's leave out the Hotglue tools and guides.
export function serverInstructions(profile) {
  const client = isClient(profile);
  return [
  "Growth Nirvana (GN) turns each client account's ad, analytics and CRM data into BigQuery datasets. Use these tools to find a client's data, query it, check it against the platforms' live APIs, connect sources, write SQL models and build reports.",
  "Accounts: one sign-in can cover several client accounts. Unless the user named the account, call list_my_accounts; if it returns more than one and the user hasn't said which, ask them; never guess. Pass that account's id as account_id on every call. Each result has an `account` {id, name}: say which client the data came from, and don't mix clients in one answer unless the user asked to compare them.",
  `Which tool: find data with search_dataset_contexts (or browse_dataset_contexts), then get_dataset_context(datasetId, includeSql: true). Numbers: create_query_execution, then poll get_query_execution until run_state is done. Live platform data, or checking a number against the source: run_platform_request with a connectorId from list_connectors / get_connector. Meta ad creatives as images you can see: get_ad_creative_media. Connect a source to BigQuery (Google Ads, Meta Ads, GA4, LinkedIn Ads, TikTok Ads, Microsoft Ads, Google Business Profile, HubSpot, Google Sheets, PostgreSQL): list_connection_sources, create_connection, then start_sign_in for a link to open or send on (also to sign an existing connection in again); client users can do this for their own account. Connections and syncs: list_connections, get_connection, run_connection, backfill_connection${client ? "" : HOTGLUE_TOOLS_HINT}. SQL models: create_dry_run / get_dry_run. Which models and tables reports actually read (Looker Studio, Connected Sheets, people): get_usage_map, list_unused_models (status used,upstream = what must keep working), get_model_usage. Saved reports: list_report_templates, report specs, get_brand_kit.`,
  "Workflow: discover, then context, then query, then report. Always load get_dataset_context with includeSql: true before writing SQL; put meta.bqDataset in table names; read and apply every caveat. Spend is _cost in combined_report and combined_report_ff, and cost in pacing_report; combined_report_ff renames Facebook to Meta, Microsoft to Bing and Twitter to X. Give the dataset, table and date range with every number.",
  "Hard rules: never guess ids, dataset names or field names. Dry-run every transformation before handing it off, and never execute one. Anything that changes something (connector accounts, syncs and kills, report templates, specs and runs, dataset context, brand kit) needs the user's explicit yes first. Never print credentials or connector config values beyond the account list. Never put a secret in connection config; use start_sign_in (credential). Never hard-code report dates.",
  `Guides: call get_guide(topic) before the work it covers: ${guideMenu(profile).replace("discover (find a dataset)", "discover")}. get_guide(\"index\", account_id) lists them all plus the client account's own guides; read those before working on that client.`,
  "An insufficient_scope error means this sign-in is read-only for that action: tell the user which permission is needed and that they can reconnect Growth Nirvana and tick it on the consent screen. Each source's setup steps, settings, tables and columns: https://docs.growthnirvana.com (https://docs.growthnirvana.com/api/connectors/<slug>.json for one source as JSON).",
  ].join(" ");
}

export const ARIA_COMMANDS = [
  "list_connector_types",
  "get_connection",
  "create_connection",
  "configure_connection",
  "request_credentials",
  "start_authorization",
  "get_inbox_address",
  "get_schedule",
  "set_schedule",
  "set_run_after",
  "delete_connection",
  "check_hotglue_sign_in",
  "copy_hotglue_sign_in",
];

const ARIA_COMMAND_DESCRIPTION = [
  "Connect a source to the account's BigQuery and manage it: 'connect Google Ads', 'get my Meta ads data into BigQuery', 'sync HubSpot', 'add a Google Sheet', 'schedule the GA4 sync'. POST /accounts/:account_id/connector_commands/aria sets up and manages Aria connections from start to finish (Google Ads, GA4, Meta, HubSpot, TikTok, LinkedIn Ads, Microsoft Ads, Google Business Profile, S3 files, Google Sheets, PostgreSQL, FranConnect, The Trade Desk reports). A person only opens a link when the source needs one. What each source syncs and its tables: https://docs.growthnirvana.com/connectors/<slug>/.",
  "Flow: list_connector_types (source_name or connector_key optional; each kind's sign_in: oauth | credential | inbox | none | imported, next_step, required_settings, streams, login field names; one kind adds its config_schema) ->",
  "create_connection (source_name, name, start_date, config in runner shape; returns connector_id aria_{id} and next_step) ->",
  "the sign-in: start_authorization for oauth (connection_id; returns authorization_url, a link whoever the user sends it to opens to sign in without a GN login, 7 days, shown once), request_credentials for credential (connection_id; returns credentials_url, a one-time page where the person types the login, and expires_at), get_inbox_address for inbox (connection_id; the address to send or forward the report emails to), Google Sheets: share each sheet with share_with_email ->",
  "configure_connection (connection_id, config keys to set or null to remove, streams, all_streams, start_date, name; keeps everything else) ->",
  "set_schedule (connection_id, cron, timezone, enabled; blank cron removes it) and set_run_after (dataset_id, connection_id or null to turn off, or run_after_dataset_id: run its own models after each successful run of that dataset instead; one or the other; cron_expression, enabled: the dataset runs after each sync that loaded rows).",
  "get_connection (connection_id) shows config without secrets, signed_in, auth_status, streams, schedule, last runs and the datasets that run after it; get_schedule reads the schedule.",
  "Never put a password, token, API key or access key in config: it is refused (secret_in_config); use request_credentials so the person types it on the runner's page. Links are shown once: pass them on, don't store them.",
  "New connector vs sign in again: to connect a source the account doesn't have yet, create_connection then start_authorization. When an existing connection's sign-in expired or was revoked (get_connection: signed_in false, auth_status, state reconnect), or the user wants a different login, don't create a new one: start_authorization on that connection_id (sign_in_again true). It keeps the connection's settings, streams, accounts, schedule and BigQuery data and replaces only the login.",
  "delete_connection (connection_id): Growth Nirvana only (GN support); a client user who wants a connection deleted asks Growth Nirvana. It deletes the connection on the Aria runner and removes it from GN; its BigQuery dataset and data are kept (dataset_kept); refused while a sync is going. Only with the user's explicit yes.",
  "check_hotglue_sign_in / copy_hotglue_sign_in: GN support only (write:aria_hotglue_sign_in_copy); don't offer them to client users. They reuse one of the account's Hotglue sign-ins for an Aria connection (hotglue_connection_id, source_name, name, start_date, account_ids; connection_id copies into a connection still waiting for its sign-in).",
  "Runs and cancel are run_connector_job / kill_connector_job with connector_id aria_{id}.",
  "Who: client users run these for their own account, the one they're a member of, with the same rights GN's connection pages give them (in accounts that connect only through Aria: managers, admins and owners), except delete_connection; GN support runs them in any account. A refused write is not_allowed with who can: pass that on, don't retry. Every command but get_schedule needs the account's Aria connections turned on; aria_not_enabled means Growth Nirvana has to turn them on: tell the user to ask Growth Nirvana.",
  "Scopes: read:aria_connections for list_connector_types, get_connection, get_schedule; write:aria_connections for the rest. insufficient_scope means this sign-in didn't tick it: tell the user to reconnect Growth Nirvana and tick 'Add and set up data connections, and make their sign-in links' on the consent screen.",
].join(" ");

export const HOTGLUE_COMMANDS = [
  "get_schedule",
  "set_schedule",
  "trigger_sync",
  "start_authorization",
  "scout_google_ads_accounts",
  "reconcile_google_ads_account_history",
  "discover_platform_accounts",
  "approve_platform_accounts",
  "sync_approved_platform_accounts",
  "delete_connection",
];

const HOTGLUE_COMMAND_DESCRIPTION = [
  "POST /accounts/:account_id/connector_commands/hotglue. Commands on one of the account's Hotglue connections (connection_id hotglue_{id} or {id}; removed connections are refused).",
  "get_schedule (connection_id, connector_id optional): the schedule Hotglue has now. set_schedule (connection_id, schedule_expression as UTC cron, state ENABLED | DISABLED, connector_id optional): returns previous_schedule and the schedule read back from Hotglue.",
  "trigger_sync (connection_id): a sync now. start_authorization (connection_id, provider tiktok_ads | microsoft_ads): a redirect_url to sign in again.",
  "scout_google_ads_accounts / reconcile_google_ads_account_history (connection_id; Google Ads only): background account discovery and history reconcile.",
  "discover_platform_accounts (connection_id): the platform accounts the sign-in sees, grouped; approve_platform_accounts (accounts [{id, action approve | link | create | dismiss, ads_client_id or ads_client_name}]); sync_approved_platform_accounts (connection_id).",
  "delete_connection (connection_id, confirm_name, drop_bigquery; GN support only): removes the connection on Hotglue then in GN; refused (still_read) while live datasets or models read it.",
  "Results use camelCase keys. Scope: write:hotglue_connections (API keys may use run:hotglue_connector_commands).",
].join(" ");

// The aria_connector_command payload: only the fields given. connection_id null (set_run_after) is kept.
export function ariaCommandPayload(args) {
  const id = (value) => (value === undefined || value === null ? value : String(value));
  const payload = {
    connection_id: id(args.connection_id),
    source_name: args.source_name,
    connector_key: args.connector_key,
    name: args.name,
    start_date: args.start_date,
    config: args.config,
    streams: args.streams,
    all_streams: args.all_streams,
    cron: args.cron,
    timezone: args.timezone,
    enabled: args.enabled,
    dataset_id: id(args.dataset_id),
    run_after_dataset_id: id(args.run_after_dataset_id),
    cron_expression: args.cron_expression,
    hotglue_connection_id: id(args.hotglue_connection_id),
    account_ids: args.account_ids,
  };
  return Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined));
}

// The hotglue_connector_command payload. Rails takes the bare numeric id.
export function hotglueCommandPayload(args) {
  const payload = {
    connection_id: args.connection_id === undefined ? undefined : String(args.connection_id).replace(/^hotglue_/, ""),
    provider: args.provider,
    connector_id: args.connector_id,
    schedule_expression: args.schedule_expression,
    state: args.state,
    accounts: args.accounts,
    confirm_name: args.confirm_name,
    drop_bigquery: args.drop_bigquery,
  };
  return Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined));
}

function reportTemplateBody(args) {
  return {
    reportTemplate: {
      name: args.name,
      description: args.description,
      queries: args.queries,
      sections: args.sections,
      defaultDateWindow: args.defaultDateWindow,
      brandKit: args.brandKit,
      schedule: args.schedule,
    },
  };
}

function reportSpecBody(args) {
  return {
    reportSpec: {
      dataset_id: args.dataset_id,
      templateId: args.templateId,
      name: args.name,
      overrides: args.overrides,
      lastEditedBy: args.lastEditedBy,
    },
  };
}

async function doRequest(method, path, params, body, accountId) {
  const common = {
    baseUrl: this.baseUrl,
    authMode: this.authMode,
    apiKey: this.apiKey,
    oauthBearerToken: this.oauthBearerToken,
    toolName: this.toolName,
    path,
    params,
    body,
    accountId,
    timeoutMs: this.timeoutMs,
    maxRetries: this.maxRetries,
  };
  if (method === "GET") return railsGet(common);
  if (method === "POST") return railsPost(common);
  if (method === "PUT") return railsPut(common);
  if (method === "DELETE") return railsRequest({ ...common, method: "DELETE" });
  return railsPatch(common);
}

function registerTool(server, config, name, meta, handler) {
  if (!toolInProfile(config?.profile, name)) return;
  const hint = sizeHintFor(meta?.inputSchema);
  server.registerTool(name, meta, async (args) => {
    try {
      const requestConfig = { ...config, toolName: name };
      const body = await handler(
        args,
        async (method, path, params, reqBody, accountId) =>
          doRequest.call(requestConfig, method, path, params, reqBody, accountId),
        config,
      );
      return toToolSuccess(body, { hint });
    } catch (error) {
      return toToolError(error);
    }
  });
}

// Registers tools declared as specs in their own modules (connection-tools.js): account_id is
// added to each input (not for global: true, a route outside one account), and
// request(args, accountId) names the GN route.
export function registerSpecTools(server, config, specs) {
  for (const spec of specs) {
    registerTool(
      server,
      config,
      spec.name,
      {
        title: spec.title,
        description: spec.description,
        inputSchema: spec.global ? z.object(spec.input) : accountOptional.extend(spec.input),
        annotations: spec.annotations,
      },
      async (args, request) => {
        const accountId = spec.global ? "me" : normalizeAccountId(args.account_id);
        const send = (route) => request(route.method, route.path, route.params ?? {}, route.body, accountId);
        return spec.run ? spec.run(args, accountId, send) : send(spec.request(args, accountId));
      },
    );
  }
}

function withDefaultMaxBytes(args) {
  return args.maxBytes === undefined ? { ...args, maxBytes: PLATFORM_MAX_BYTES_DEFAULT } : args;
}

// row_limit: GN's default (1,000) when not given; a caller's value is capped at 5,000.
// The result-size cap still shortens rows that don't fit.
export function queryRowLimit(args) {
  if (args.row_limit === undefined) return undefined;
  return Math.min(args.row_limit, QUERY_ROW_LIMIT_MAX);
}

function boundRequest(config, name) {
  const requestConfig = { ...config, toolName: name };
  return (method, path, params, reqBody, accountId) =>
    doRequest.call(requestConfig, method, path, params, reqBody, accountId);
}

function guideResult(payload, text) {
  return { structuredContent: payload, content: [{ type: "text", text }] };
}

function guideError(code, message, details = {}) {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: { code, message, ...details } }, null, 2) }],
    isError: true,
  };
}

// The client account's own guides (GN GET /accounts/:id/guides). GN checks the caller can use
// that account; any failure means "none for this caller", never another account's guides.
async function clientGuideList(request, accountId) {
  try {
    const body = await request("GET", `/accounts/${accountId}/guides`, {}, undefined, accountId);
    return { account: body?.account ?? null, guides: Array.isArray(body?.data) ? body.data : [] };
  } catch (error) {
    return { account: null, guides: [], error };
  }
}

export async function getGuide(request, args, profile) {
  const topic = normalizeTopic(args.topic);
  const accountGiven = args.account_id !== undefined && args.account_id !== null && args.account_id !== "";
  const accountId = normalizeAccountId(args.account_id);

  if (topic === "index") {
    const listed = await clientGuideList(request, accountId);
    let clientNote = null;
    if (listed.guides.length === 0) {
      clientNote = accountGiven
        ? "This account has no guides of its own."
        : "Pass account_id to also list that client account's own guides.";
      if (listed.error?.code === "account_required") {
        clientNote = "Pass account_id (from list_my_accounts) to also list that client account's own guides.";
      }
    }
    const payload = {
      topic: "index",
      account: listed.account,
      general: generalTopics(profile),
      account_topics: listed.guides.map((guide) => guide.topic),
    };
    return guideResult(payload, indexText({ account: listed.account, clientGuides: listed.guides, clientNote, profile }));
  }

  const general = generalGuide(topic, profile);
  if (general) {
    return guideResult({ topic, scope: "general", title: general.title, description: general.description }, general.content);
  }

  // A general topic this server doesn't serve (support-only on the client server), or not a topic.
  if (GENERAL_TOPICS.includes(topic) || !TOPIC_PATTERN.test(topic)) {
    return guideError("unknown_guide", unknownTopicMessage(String(args.topic ?? ""), [], profile), {
      topics: ["index", ...generalTopics(profile)],
    });
  }

  try {
    const body = await request("GET", `/accounts/${accountId}/guides/${topic}`, {}, undefined, accountId);
    const guide = body?.data || {};
    return guideResult(
      { topic, scope: "account", account: body?.account ?? null, title: guide.title, description: guide.description },
      `${guide.content ?? ""}`,
    );
  } catch (error) {
    // Unknown here, or not an account this caller can use: the same answer either way.
    const clientTopics = error?.code === "guide_not_found" ? (error.errors?.[0]?.topics ?? []) : [];
    return guideError("unknown_guide", unknownTopicMessage(topic, clientTopics, profile), {
      topics: ["index", ...generalTopics(profile), ...clientTopics],
    });
  }
}

// config.profile: "support" (default, every tool) or "client" (no staff-only tools; see profiles.js).
export function createServer(config) {
  const profile = normalizeProfile(config?.profile);
  config = { ...config, profile };
  const server = new McpServer(
    { name: "growth-nirvana-rails-mcp", version: SERVER_VERSION },
    { instructions: serverInstructions(profile) },
  );

  registerTool(
    server,
    config,
    "list_my_accounts",
    {
      title: "List My Accounts",
      description:
        "GET /me/accounts: the Growth Nirvana client accounts this sign-in can use, as {id, name, role}. Call this first when the user hasn't named an account; if there is more than one, ask the user which account before using other tools, then pass its id as account_id. q filters by name.",
      inputSchema: z.object({
        q: z.string().optional(),
        page: z.number().int().positive().optional(),
        per_page: z.number().int().positive().optional(),
      }),
      annotations: readAnnotations,
    },
    async (args, request) =>
      request("GET", "/me/accounts", { q: args.q, page: args.page, per_page: args.per_page }, undefined, "me"),
  );

  server.registerTool(
    "get_guide",
    {
      title: "Get Guide",
      description:
        `How to do a kind of Growth Nirvana work well: the steps, rules and SQL or API examples. Call it before the work: ${guideMenu(profile)}. topic "index" lists every topic; with account_id it also lists that client account's own guides (for example its connector map or report definitions), which get_guide serves only with that account_id.`,
      inputSchema: z.object({
        topic: z.string().min(1).describe('A topic from get_guide("index"), for example discover, bundle_query, meta_creatives.'),
        account_id: accountField.optional(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return await getGuide(boundRequest(config, "get_guide"), args, profile);
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    "get_ad_creative_media",
    {
      title: "Get Ad Creative Media",
      description:
        `Meta ads as you'd see them: for each ad its name, creative id, video_id, primary text and headline, and the creative's image at 1080x1920 (a video's opening frame) as image content. Pass ad_ids, or ad_account_id with limit (default ${MEDIA_DEFAULT_ADS}, at most ${MEDIA_MAX_ADS} ads per call; effective_status filters, for example ["ACTIVE"]). include_video_source also reads each video from its Facebook Page (GET /{video_id}?fields=source,length,thumbnails): video_source (a time-limited MP4 URL), video_length_seconds and video_thumbnails. When the sign-in has no Page permission (Meta #10) the ad has video_error "Sign in again and allow your Page to get video frames." (pass it on as is), and video_source from the ad account's advideos library when it is there. Every Graph call and image download goes through platform_request with the same policy checks: connector_id (hotglue_{id} or aria_{id}, a Meta connector) must belong to account_id and the ad account must be in its account list. get_guide("meta_creatives"). Scope: read:connectors.`,
      inputSchema: z
        .object({
          account_id: accountField.optional(),
          connector_id: z.union([z.string().min(1), z.number().int()]),
          ad_ids: z.array(z.union([z.string().regex(/^\d+$/), z.number().int()])).max(MEDIA_MAX_ADS).optional(),
          ad_account_id: z.union([z.string().regex(/^(act_)?\d+$/), z.number().int()]).optional(),
          limit: z.number().int().positive().max(MEDIA_MAX_ADS).optional(),
          effective_status: z.array(z.string().regex(/^[A-Z_]+$/)).optional(),
          include_video_source: z.boolean().optional(),
        })
        .refine((args) => (args.ad_ids?.length ?? 0) > 0 || args.ad_account_id !== undefined, {
          message: "Pass ad_ids or ad_account_id",
        }),
      annotations: readAnnotations,
    },
    async (args) => {
      try {
        return await getAdCreativeMedia(boundRequest(config, "get_ad_creative_media"), args, {
          accountId: normalizeAccountId(args.account_id),
        });
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  registerTool(
    server,
    config,
    "search_accounts",
    {
      title: "Search Accounts",
      annotations: readAnnotations,
      description:
        "GET /accounts/search across all of Growth Nirvana. Master API key only; signed-in users get a 403 and should use list_my_accounts. Scope: read:accounts.",
      inputSchema: qRequired.extend({
        page: z.number().int().positive().optional(),
        per_page: z.number().int().positive().optional(),
      }),
    },
    async (args, request) =>
      request("GET", "/accounts/search", { q: args.q, page: args.page, per_page: args.per_page }, undefined, "global"),
  );

  registerTool(
    server,
    config,
    "browse_dataset_contexts",
    {
      title: "Browse Dataset Contexts",
      description:
        "Browse compact dataset context catalog rows before raw dataset listing. Scope: read:datasets read:dataset_contexts.",
      inputSchema: z.object({
        account_id: accountField.optional(),
        ...contextPagingFields,
        includeReporting: z.boolean().optional(),
        includeAdClientDatasets: z.boolean().optional(),
      }),
      annotations: readAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/dataset_contexts`,
        {
          page: args.page,
          per_page: args.perPage,
          include_reporting: args.includeReporting,
          include_ad_client_datasets: args.includeAdClientDatasets,
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "search_dataset_contexts",
    {
      title: "Search Dataset Contexts",
      description:
        "Step 1 of every data task: find the client's dataset by client, source, purpose, table concept or business question, then call get_dataset_context with includeSql: true. get_guide(\"discover\"). Scope: read:datasets read:dataset_contexts.",
      inputSchema: z.object({
        account_id: accountField.optional(),
        q: z.string().min(1),
        ...contextPagingFields,
      }),
      annotations: readAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/dataset_contexts/search`,
        { q: args.q, page: args.page, per_page: args.perPage },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_dataset_context",
    {
      title: "Get Dataset Context",
      description:
        "Step 2: the dataset's schema, compiled SQL (includeSql: true), coverage, caveats, pacing and live-API platforms. Call it before writing any SQL; put meta.bqDataset in table names and apply every caveat. Spend is _cost in combined_report / combined_report_ff and cost in pacing_report. Scope: read:datasets read:dataset_contexts.",
      inputSchema: z.object({
        account_id: accountField.optional(),
        datasetId: z.union([z.string(), z.number()]),
        includeSql: z.boolean().optional(),
        sqlModels: z.string().optional(),
      }),
      annotations: readAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/datasets/${String(args.datasetId)}/context`,
        { include_sql: args.includeSql, sql_models: args.sqlModels },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "suggest_dataset_context",
    {
      title: "Suggest Dataset Context",
      description:
        "Draft dataset context from existing metadata without saving. Scope: read:datasets read:dataset_contexts.",
      inputSchema: z.object({
        account_id: accountField.optional(),
        datasetId: z.union([z.string(), z.number()]),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "POST",
        `/accounts/${accountId}/datasets/${String(args.datasetId)}/context/suggestions`,
        {},
        {},
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "update_dataset_context",
    {
      title: "Update Dataset Context",
      description:
        "Persist user-approved dataset context changes only after explicit user approval. Scope: write:dataset_contexts.",
      inputSchema: z.object({
        account_id: accountField.optional(),
        datasetId: z.union([z.string(), z.number()]),
        datasetContext: datasetContextPayload,
      }),
      annotations: destructiveIdempotentAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "PATCH",
        `/accounts/${accountId}/datasets/${String(args.datasetId)}/context`,
        {},
        { datasetContext: args.datasetContext },
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "list_connectors",
    {
      title: "List Connectors",
      annotations: readAnnotations,
      description:
        "GET /accounts/:account_id/connectors: Fivetran, Hotglue and Aria connectors. provider filters to one. Aria rows (id aria_{id}) carry an aria object: run status and step, last error, schedule, accounts, streams. Scope: read:connectors.",
      inputSchema: accountOptional.extend({
        provider: z.enum(["fivetran", "hotglue", "aria"]).optional(),
        q: z.string().optional(),
        status: z.string().optional(),
        ...pagingFields,
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/connectors`,
        {
          provider: args.provider,
          q: args.q,
          status: args.status,
          updated_since: args.updated_since,
          page: args.page,
          per_page: args.per_page,
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_connector",
    {
      title: "Get Connector",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/connectors/:id. Scope: read:connectors. connector_id may be hotglue_{id}, fivetran_{id}, aria_{id}, or the bare numeric id (Hotglue is matched first; Aria needs its prefix).",
      inputSchema: accountOptional.extend({
        connector_id: z.union([z.string().min(1), z.number().int()]),
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/connectors/${String(args.connector_id)}`,
        {},
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_connector_linked_source",
    {
      title: "Get Connector Linked Source",
      description:
        "GET Hotglue linked source config and field map with secrets removed. Read only the field you need (usually the account list); never repeat other config values. Scope: read:connectors.",
      inputSchema: accountOptional.extend({
        connector_id: z.union([z.string().min(1), z.number().int()]),
      }),
      annotations: readAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/connectors/${String(args.connector_id)}/linked_source`,
        {},
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "update_connector_linked_source",
    {
      title: "Update Connector Linked Source",
      description:
        "PATCH a Hotglue linked source. Blank fields are omitted so Hotglue does not wipe stored values. Each write saves a snapshot that restore_connector_linked_source can put back. Scope: write:hotglue_connections.",
      inputSchema: accountOptional.extend({
        connector_id: z.union([z.string().min(1), z.number().int()]),
        config: jsonObject.optional(),
        field_map: jsonObject.optional(),
        fieldMap: jsonObject.optional(),
      }),
      annotations: destructiveIdempotentAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      const body = {};
      if (args.config !== undefined) body.config = args.config;
      const fieldMap = args.fieldMap ?? args.field_map;
      if (fieldMap !== undefined) body.fieldMap = fieldMap;
      return request(
        "PATCH",
        `/accounts/${accountId}/connectors/${String(args.connector_id)}/linked_source`,
        {},
        body,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "add_connector_accounts",
    {
      title: "Add Connector Accounts",
      description:
        "Append account ids onto the Hotglue linked source. Does not replace the existing list. Blank fields are omitted. Each write saves a snapshot that restore_connector_linked_source can put back. An added account starts syncing and becomes reachable by platform_request: show the plan and get the user's explicit yes first, then re-read the list. get_guide(\"connections\"). Scope: write:hotglue_connections.",
      inputSchema: accountOptional.extend({
        connector_id: z.union([z.string().min(1), z.number().int()]),
        account_ids: z.union([z.string(), z.array(z.union([z.string(), z.number()]))]),
      }),
      annotations: writeAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "POST",
        `/accounts/${accountId}/connectors/${String(args.connector_id)}/linked_source/accounts`,
        {},
        { accountIds: args.account_ids },
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "list_connector_linked_source_snapshots",
    {
      title: "List Connector Linked Source Snapshots",
      description:
        "GET saved Hotglue linked source snapshots (id, time, account id count, field map keys). Scope: read:connectors.",
      inputSchema: accountOptional.extend({
        connector_id: z.union([z.string().min(1), z.number().int()]),
      }),
      annotations: readAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/connectors/${String(args.connector_id)}/linked_source_snapshots`,
        {},
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "restore_connector_linked_source",
    {
      title: "Restore Connector Linked Source",
      description:
        "Write a saved Hotglue linked source snapshot back. The current config is snapshotted first so the restore can be undone. Blank fields are omitted. Scope: write:hotglue_connections.",
      inputSchema: accountOptional.extend({
        connector_id: z.union([z.string().min(1), z.number().int()]),
        snapshot_id: z.union([z.string().min(1), z.number().int()]),
      }),
      annotations: destructiveAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "POST",
        `/accounts/${accountId}/connectors/${String(args.connector_id)}/linked_source_snapshots/${String(args.snapshot_id)}/restore`,
        {},
        {},
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "list_connector_jobs",
    {
      title: "List Connector Jobs",
      description:
        "GET jobs for a connector: Hotglue jobs (id, name, tap, status, timestamps), or for aria_{id} the Aria connection's run history (status, trigger, overrides, error, records, tables, times), newest first. Scope: read:connectors.",
      inputSchema: accountOptional.extend({
        connector_id: z.union([z.string().min(1), z.number().int()]),
        count: z.number().int().positive().optional(),
        page: z.number().int().positive().optional(),
        from: z.string().optional(),
        to: z.string().optional(),
      }),
      annotations: readAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/connectors/${String(args.connector_id)}/jobs`,
        {
          count: args.count,
          page: args.page,
          from: args.from,
          to: args.to,
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "run_connector_job",
    {
      title: "Run Connector Job",
      description:
        "POST a job. Hotglue: optional overrides apply to this job only and do not change the saved connection. Aria (connector_id aria_{id}): optional accounts (ids, some of the connection's), streams, override_start_date / override_end_date (re-sync that range and reset the bookmarks) and transform_only, for this run only; the run starts in the background (poll list_connector_jobs or get_connector). Blank fields are omitted. Only with the user's explicit yes. Scope: write:hotglue_connections.",
      inputSchema: accountOptional.extend({
        connector_id: z.union([z.string().min(1), z.number().int()]),
        job_name: z.string().optional(),
        jobName: z.string().optional(),
        override_start_date: z.string().optional(),
        overrideStartDate: z.string().optional(),
        override_end_date: z.string().optional(),
        overrideEndDate: z.string().optional(),
        override_source_config: jsonObject.optional(),
        overrideSourceConfig: jsonObject.optional(),
        override_field_map: jsonObject.optional(),
        overrideFieldMap: jsonObject.optional(),
        override_selected_tables: jsonObject.optional(),
        overrideSelectedTables: jsonObject.optional(),
        override_target_config: jsonObject.optional(),
        overrideTargetConfig: jsonObject.optional(),
        accounts: z.array(z.union([z.string(), z.number()])).optional(),
        streams: z.array(z.string()).optional(),
        transform_only: z.boolean().optional(),
        transformOnly: z.boolean().optional(),
      }),
      annotations: destructiveAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      const body = {
        jobName: args.jobName ?? args.job_name,
        overrideStartDate: args.overrideStartDate ?? args.override_start_date,
        overrideEndDate: args.overrideEndDate ?? args.override_end_date,
        overrideSourceConfig: args.overrideSourceConfig ?? args.override_source_config,
        overrideFieldMap: args.overrideFieldMap ?? args.override_field_map,
        overrideSelectedTables: args.overrideSelectedTables ?? args.override_selected_tables,
        overrideTargetConfig: args.overrideTargetConfig ?? args.override_target_config,
        accounts: args.accounts?.map(String),
        streams: args.streams,
        transformOnly: args.transformOnly ?? args.transform_only,
      };
      return request(
        "POST",
        `/accounts/${accountId}/connectors/${String(args.connector_id)}/jobs`,
        {},
        body,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "kill_connector_job",
    {
      title: "Kill Connector Job",
      description:
        "POST to stop a running job: Hotglue (pass jobId from list_connector_jobs), or an Aria connection's running sync (connector_id aria_{id}; no job id needed). Only with the user's explicit yes. Scope: write:hotglue_connections.",
      inputSchema: accountOptional.extend({
        connector_id: z.union([z.string().min(1), z.number().int()]),
        job_id: z.string().min(1).optional(),
        jobId: z.string().min(1).optional(),
        job_root: z.string().min(1).optional(),
        jobRoot: z.string().min(1).optional(),
        external_job_id: z.string().min(1).optional(),
        externalJobId: z.string().min(1).optional(),
        reason: z.string().optional(),
      }),
      annotations: destructiveIdempotentAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "POST",
        `/accounts/${accountId}/connectors/${String(args.connector_id)}/jobs/kill`,
        {},
        {
          jobId: args.jobId ?? args.job_id,
          jobRoot: args.jobRoot ?? args.job_root,
          externalJobId: args.externalJobId ?? args.external_job_id,
          reason: args.reason,
        },
        accountId,
      );
    },
  );


  registerSpecTools(server, config, CONNECTION_TOOLS);
  registerSpecTools(server, config, PACKAGE_TOOLS);
  registerSpecTools(server, config, TRANSFORMATION_TOOLS);
  registerSpecTools(server, config, RESTORE_TOOLS);
  registerSpecTools(server, config, DIMENSION_TOOLS);
  registerSpecTools(server, config, ORGANIZATION_TOOLS);
  registerSpecTools(server, config, MEMBER_TOOLS);
  registerSpecTools(server, config, RUN_TOOLS);
  registerSpecTools(server, config, HOTGLUE_TOOLS);
  registerSpecTools(server, config, USAGE_TOOLS);

  registerTool(
    server,
    config,
    "aria_connector_command",
    {
      title: "Aria Connector Command",
      description: ARIA_COMMAND_DESCRIPTION,
      inputSchema: accountOptional.extend({
        command: z.enum(ARIA_COMMANDS),
        connection_id: z
          .union([z.string().min(1), z.number().int(), z.null()])
          .optional()
          .describe("The Aria connection: aria_{id} or {id}. start_authorization on an existing connection signs in again and keeps its settings and data. set_run_after: null (or empty) turns run-after off. copy_hotglue_sign_in (GN support): the pending connection to copy the sign-in into."),
        source_name: z
          .string()
          .optional()
          .describe("create_connection / list_connector_types: the GN source (google_ads, google_analytics_4, facebook_ads, hubspot, linkedin_ads, tiktok_ads, s3, google_sheets, franconnect, the_trade_desk) or its runner connector key."),
        connector_key: z.string().optional().describe("list_connector_types: a runner connector key (googleads, s3_files...) instead of source_name."),
        name: z.string().optional(),
        start_date: z.string().optional().describe("YYYY-MM-DD. create_connection: default 30 days ago (sources that take one)."),
        config: jsonObject
          .optional()
          .describe(
            "create_connection / configure_connection: the connector's settings in runner shape, from list_connector_types' config_schema (S3 bucket and reports, Google Sheets sheets, FranConnect tenant_host, The Trade Desk reports [{stream, mode, keys}] and history_days, streams, lookback_days...). configure_connection changes only the keys given; null removes one. Never a login, password, token or key: those are refused; use request_credentials.",
          ),
        streams: z.array(z.string()).optional().describe("configure_connection: sync exactly these streams (drops all_streams)."),
        all_streams: z.boolean().optional().describe("configure_connection: true syncs every stream, including new ones (drops the list)."),
        cron: z.string().optional().describe("set_schedule: cron expression; blank removes the schedule."),
        timezone: z.string().optional().describe("set_schedule: IANA time zone (default UTC)."),
        enabled: z.boolean().optional().describe("set_schedule: the schedule is on. set_run_after: the dataset is enabled."),
        dataset_id: z.union([z.string().min(1), z.number().int()]).optional().describe("set_run_after: the dataset to run after the connection syncs."),
        run_after_dataset_id: z
          .union([z.string().min(1), z.number().int()])
          .optional()
          .describe("set_run_after: run the dataset's own models after each successful run of this other dataset instead of a connection (omit connection_id)."),
        cron_expression: z.string().optional().describe("set_run_after: the dataset's own schedule too; empty removes it."),
        hotglue_connection_id: z.union([z.string().min(1), z.number().int()]).optional().describe("check_hotglue_sign_in / copy_hotglue_sign_in: hotglue_{id} or {id}."),
        account_ids: z.union([z.literal("all"), z.array(z.string())]).optional().describe("copy_hotglue_sign_in: \"all\" (default) or ad account ids."),
      }),
      annotations: destructiveAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "POST",
        `/accounts/${accountId}/connector_commands/aria`,
        {},
        { command: args.command, payload: ariaCommandPayload(args) },
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "hotglue_connector_command",
    {
      title: "Hotglue Connector Command",
      description: HOTGLUE_COMMAND_DESCRIPTION,
      inputSchema: accountOptional.extend({
        command: z.enum(HOTGLUE_COMMANDS),
        connection_id: z
          .union([z.string().min(1), z.number().int()])
          .optional()
          .describe("The Hotglue connection: hotglue_{id} or {id} (from list_connectors)."),
        provider: z.enum(["tiktok_ads", "microsoft_ads"]).optional().describe("start_authorization only."),
        connector_id: z.string().optional().describe("get_schedule / set_schedule: Hotglue's connector id, when the connection has more than one."),
        schedule_expression: z.string().optional().describe("set_schedule: UTC cron, e.g. 0 4,10,16,22 * * *."),
        state: z.enum(["ENABLED", "DISABLED"]).optional().describe("set_schedule: default ENABLED."),
        accounts: z
          .array(
            z.object({
              id: z.union([z.string(), z.number()]),
              action: z.enum(["approve", "link", "create", "dismiss"]).optional(),
              ads_client_id: z.union([z.string(), z.number()]).optional(),
              ads_client_name: z.string().optional(),
            }),
          )
          .optional()
          .describe("approve_platform_accounts: platform account rows (ids from discover_platform_accounts) and what to do with each."),
        confirm_name: z.string().optional().describe("delete_connection: the connection's exact name."),
        drop_bigquery: z.boolean().optional().describe("delete_connection: also drop its BigQuery data (default false: kept)."),
      }),
      annotations: destructiveAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "POST",
        `/accounts/${accountId}/connector_commands/hotglue`,
        {},
        { command: args.command, payload: hotglueCommandPayload(args) },
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "platform_request",
    {
      title: "Platform API Request",
      description:
        `POST platform_request (202 Accepted). Queues a policy-enforced live ad or analytics platform HTTP call (Google Ads, Meta, TikTok, Microsoft Ads, GA4, LinkedIn Ads, HubSpot, ChatGPT Ads, Snapchat Ads, LinkedIn Pages, Business Profile, Google Sheets, Search Console, Simpli.fi, El Toro, CallRail). Useful for checking report numbers (and warehouse numbers) against the platform API. ${PLATFORMS_NOTE} ${LINKEDIN_PLATFORM_NOTE} ${META_PLATFORM_NOTE} connectorId is hotglue_{id} or aria_{id} (an Aria connection; its sign-in lives on the Aria runner), or pass datasetId. Poll get_platform_request with platform_request_id. Check status_code and the vendor error in the body, not just the status. get_guide(\"platform_requests\"). Scope: read:connectors.`,
      inputSchema: accountOptional.extend(platformRequestFields),
      annotations: destructiveAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "POST",
        platformRequestPostPath(accountId, args),
        {},
        platformRequestBody(withDefaultMaxBytes(args)),
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_platform_request",
    {
      title: "Get Platform API Request",
      description:
        "GET /accounts/:account_id/platform_requests/:platform_request_id. Poll queued platform_request status and vendor response body. Scope: read:connectors.",
      inputSchema: accountOptional.extend({
        platform_request_id: z.string().uuid(),
        excludeBody: z.boolean().optional(),
      }),
      annotations: readAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/platform_requests/${args.platform_request_id}`,
        args.excludeBody ? { excludeBody: true } : {},
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "run_platform_request",
    {
      title: "Run Platform API Request",
      description:
        `POST platform_request then poll until completed or failed (or max_wait_ms). Prefer this over manual poll loops. Platforms: Google Ads, Meta, TikTok, Microsoft Ads, GA4, LinkedIn Ads, HubSpot, ChatGPT Ads, Snapchat Ads, LinkedIn Pages, Business Profile, Google Sheets, Search Console, Simpli.fi, El Toro, CallRail; useful for checking report numbers against the platform API. ${PLATFORMS_NOTE} ${LINKEDIN_PLATFORM_NOTE} ${META_PLATFORM_NOTE} Scope: read:connectors.`,
      inputSchema: accountOptional.extend({
        ...platformRequestFields,
        max_wait_ms: z.number().int().positive().optional(),
        poll_interval_ms: z.number().int().positive().optional(),
        excludeBody: z.boolean().optional(),
      }),
      annotations: destructiveAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      const queued = await request(
        "POST",
        platformRequestPostPath(accountId, args),
        {},
        platformRequestBody(withDefaultMaxBytes(args)),
        accountId,
      );
      const platformRequestId = queued?.data?.platform_request_id;
      if (!platformRequestId) {
        throw new Error("Missing platform_request_id in platform_request response");
      }
      return pollPlatformRequestUntilTerminal(request, {
        accountId,
        platformRequestId,
        maxWaitMs: Math.min(args.max_wait_ms ?? PLATFORM_WAIT_MS_DEFAULT, PLATFORM_WAIT_MS_MAX),
        pollIntervalMs: args.poll_interval_ms ?? 1_000,
        excludeBody: args.excludeBody ?? false,
      });
    },
  );

  registerTool(
    server,
    config,
    "list_datasets",
    {
      title: "List Datasets",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/datasets. deleted: true lists deleted datasets (restore_dataset brings one back). Scope: read:datasets.",
      inputSchema: accountOptional.extend({
        ...pagingFields,
        deleted: z.boolean().optional(),
        type: z.string().optional(),
        enabled: z.union([z.boolean(), z.string()]).optional(),
        include: datasetInclude,
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/datasets`,
        {
          page: args.page,
          per_page: args.per_page,
          updated_since: args.updated_since,
          type: args.type,
          enabled: args.enabled,
          include: args.include,
          deleted: args.deleted ? "true" : undefined,
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "search_datasets",
    {
      title: "Search Datasets",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/datasets/search. Scope: read:datasets.",
      inputSchema: accountOptional.extend({
        q: z.string().min(1),
        ...pagingFields,
        type: z.string().optional(),
        enabled: z.union([z.boolean(), z.string()]).optional(),
        include: datasetInclude,
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/datasets/search`,
        {
          q: args.q,
          page: args.page,
          per_page: args.per_page,
          updated_since: args.updated_since,
          type: args.type,
          enabled: args.enabled,
          include: args.include,
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_dataset",
    {
      title: "Get Dataset",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/datasets/:id. Scope: read:datasets.",
      inputSchema: accountOptional.extend({
        dataset_id: z.union([z.string(), z.number()]),
        include: datasetInclude,
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/datasets/${String(args.dataset_id)}`,
        { include: args.include },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "list_warehouse_tables",
    {
      title: "List Warehouse Tables",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/warehouse_tables. Scope: read:warehouse_tables.",
      inputSchema: accountOptional.extend({
        ...pagingFields,
        name: z.string().optional(),
        include: tableInclude,
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/warehouse_tables`,
        {
          page: args.page,
          per_page: args.per_page,
          updated_since: args.updated_since,
          name: args.name,
          include: args.include,
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "search_warehouse_tables",
    {
      title: "Search Warehouse Tables",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/warehouse_tables/search. Scope: read:warehouse_tables.",
      inputSchema: accountOptional.extend({
        q: z.string().min(1),
        page: z.number().int().positive().optional(),
        per_page: z.number().int().positive().optional(),
        include: tableInclude,
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/warehouse_tables/search`,
        { q: args.q, page: args.page, per_page: args.per_page, include: args.include },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_warehouse_table",
    {
      title: "Get Warehouse Table",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/warehouse_tables/:id. Scope: read:warehouse_tables.",
      inputSchema: accountOptional.extend({
        warehouse_table_id: z.union([z.string(), z.number()]),
        include: tableInclude,
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/warehouse_tables/${String(args.warehouse_table_id)}`,
        { include: args.include },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "list_dataset_warehouse_tables",
    {
      title: "List Dataset Warehouse Tables",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/datasets/:dataset_id/warehouse_tables. Scope: read:warehouse_tables.",
      inputSchema: accountOptional.extend({
        dataset_id: z.union([z.string(), z.number()]),
        ...pagingFields,
        name: z.string().optional(),
        include: tableInclude,
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/datasets/${String(args.dataset_id)}/warehouse_tables`,
        {
          page: args.page,
          per_page: args.per_page,
          updated_since: args.updated_since,
          name: args.name,
          include: args.include,
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_dataset_warehouse_table",
    {
      title: "Get Dataset Warehouse Table",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/datasets/:dataset_id/warehouse_tables/:id. Scope: read:warehouse_tables.",
      inputSchema: accountOptional.extend({
        dataset_id: z.union([z.string(), z.number()]),
        warehouse_table_id: z.union([z.string(), z.number()]),
        include: tableInclude,
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/datasets/${String(args.dataset_id)}/warehouse_tables/${String(args.warehouse_table_id)}`,
        { include: args.include },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "list_warehouse_fields",
    {
      title: "List Warehouse Fields",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/warehouse_fields. Scope: read:warehouse_tables.",
      inputSchema: accountOptional.extend({
        ...pagingFields,
        name: z.string().optional(),
        include: fieldInclude,
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/warehouse_fields`,
        {
          page: args.page,
          per_page: args.per_page,
          updated_since: args.updated_since,
          name: args.name,
          include: args.include,
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "search_warehouse_fields",
    {
      title: "Search Warehouse Fields",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/warehouse_fields/search. Scope: read:warehouse_tables.",
      inputSchema: accountOptional.extend({
        q: z.string().min(1),
        page: z.number().int().positive().optional(),
        per_page: z.number().int().positive().optional(),
        include: fieldInclude,
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/warehouse_fields/search`,
        { q: args.q, page: args.page, per_page: args.per_page, include: args.include },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_warehouse_field",
    {
      title: "Get Warehouse Field",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/warehouse_fields/:id. Scope: read:warehouse_tables.",
      inputSchema: accountOptional.extend({
        warehouse_field_id: z.union([z.string(), z.number()]),
        include: fieldInclude,
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/warehouse_fields/${String(args.warehouse_field_id)}`,
        { include: args.include },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "list_dataset_warehouse_fields",
    {
      title: "List Dataset Warehouse Fields",
      annotations: readAnnotations,
      description:
        "GET /accounts/:account_id/datasets/:dataset_id/warehouse_tables/:warehouse_table_id/warehouse_fields. Scope: read:warehouse_tables.",
      inputSchema: accountOptional.extend({
        dataset_id: z.union([z.string(), z.number()]),
        warehouse_table_id: z.union([z.string(), z.number()]),
        ...pagingFields,
        name: z.string().optional(),
        include: fieldInclude,
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/datasets/${String(args.dataset_id)}/warehouse_tables/${String(args.warehouse_table_id)}/warehouse_fields`,
        {
          page: args.page,
          per_page: args.per_page,
          updated_since: args.updated_since,
          name: args.name,
          include: args.include,
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_dataset_warehouse_field",
    {
      title: "Get Dataset Warehouse Field",
      annotations: readAnnotations,
      description:
        "GET /accounts/:account_id/datasets/:dataset_id/warehouse_tables/:warehouse_table_id/warehouse_fields/:id. Scope: read:warehouse_tables.",
      inputSchema: accountOptional.extend({
        dataset_id: z.union([z.string(), z.number()]),
        warehouse_table_id: z.union([z.string(), z.number()]),
        warehouse_field_id: z.union([z.string(), z.number()]),
        include: fieldInclude,
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/datasets/${String(args.dataset_id)}/warehouse_tables/${String(args.warehouse_table_id)}/warehouse_fields/${String(args.warehouse_field_id)}`,
        { include: args.include },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "list_dataset_transformation_models",
    {
      title: "List Dataset Transformation Models",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/datasets/:dataset_id/transformation_models. deleted: true lists the deleted models that can still be restored (until purge_at). Scope: read:transformation_models.",
      inputSchema: accountOptional.extend({
        dataset_id: z.union([z.string(), z.number()]),
        ...pagingFields,
        folder_id: z.union([z.string(), z.number()]).optional(),
        deleted: z.boolean().optional(),
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/datasets/${String(args.dataset_id)}/transformation_models`,
        {
          page: args.page,
          per_page: args.per_page,
          updated_since: args.updated_since,
          folder_id: args.folder_id,
          deleted: args.deleted ? "true" : undefined,
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_dataset_transformation_model",
    {
      title: "Get Dataset Transformation Model",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/datasets/:dataset_id/transformation_models/:id. Scope: read:transformation_models.",
      inputSchema: accountOptional.extend({
        dataset_id: z.union([z.string(), z.number()]),
        transformation_model_id: z.union([z.string(), z.number()]),
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/datasets/${String(args.dataset_id)}/transformation_models/${String(args.transformation_model_id)}`,
        {},
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "list_transformation_models",
    {
      title: "List Transformation Models",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/transformation_models. Scope: read:transformation_models.",
      inputSchema: accountOptional.extend({
        page: z.number().int().positive().optional(),
        per_page: z.number().int().positive().optional(),
        dataset_id: z.union([z.string(), z.number()]).optional(),
        updated_since: z.string().optional(),
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/transformation_models`,
        {
          page: args.page,
          per_page: args.per_page,
          dataset_id: args.dataset_id,
          updated_since: args.updated_since,
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_transformation_model",
    {
      title: "Get Transformation Model",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/transformation_models/:id. Scope: read:transformation_models.",
      inputSchema: accountOptional.extend({
        transformation_model_id: z.union([z.string(), z.number()]),
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/transformation_models/${String(args.transformation_model_id)}`,
        {},
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "search_transformation_models",
    {
      title: "Search Transformation Models",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/transformation_models/search. Scope: read:transformation_models.",
      inputSchema: accountOptional.extend({
        q: z.string().min(1),
        dataset_id: z.union([z.string(), z.number()]).optional(),
        updated_since: z.string().optional(),
        page: z.number().int().positive().optional(),
        per_page: z.number().int().positive().optional(),
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/transformation_models/search`,
        {
          q: args.q,
          dataset_id: args.dataset_id,
          updated_since: args.updated_since,
          page: args.page,
          per_page: args.per_page,
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "list_data_transformations",
    {
      title: "List Data Transformations",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/data_transformations. Scope: read:data_transformations.",
      inputSchema: accountOptional.extend({
        page: z.number().int().positive().optional(),
        per_page: z.number().int().positive().optional(),
        dataset_id: z.union([z.string(), z.number()]).optional(),
        active: z.union([z.boolean(), z.string()]).optional(),
        updated_since: z.string().optional(),
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/data_transformations`,
        {
          page: args.page,
          per_page: args.per_page,
          dataset_id: args.dataset_id,
          active: args.active,
          updated_since: args.updated_since,
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_data_transformation",
    {
      title: "Get Data Transformation",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/data_transformations/:id. Scope: read:data_transformations.",
      inputSchema: accountOptional.extend({ data_transformation_id: z.union([z.string(), z.number()]) }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/data_transformations/${String(args.data_transformation_id)}`,
        {},
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_dataset_client_config",
    {
      title: "Get Dataset Client Config",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/datasets/:dataset_id/client_dataset_config. Scope: read:client_dataset_config.",
      inputSchema: accountOptional.extend({ dataset_id: z.union([z.string(), z.number()]) }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/datasets/${String(args.dataset_id)}/client_dataset_config`,
        {},
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "create_query_execution",
    {
      title: "Create Query Execution",
      annotations: readAnnotations,
      description:
        "POST /accounts/:account_id/query_executions: run one SELECT on BigQuery. SELECT only; GN dry-runs the SQL and refuses other statements (422 not_a_select) — use create_statement_execution for INSERT, UPDATE, DELETE, MERGE, CREATE, DROP, ALTER or TRUNCATE. Reference tables as `<meta.bqDataset>.<table>` from get_dataset_context; never guess dataset or field names. Poll get_query_execution until run_state is done. Never send transformation or model SQL here (dry-run it with create_dry_run). get_guide(\"bundle_query\"). Scope: run:query_executions.",
      inputSchema: accountOptional.extend({
        query: z.string().min(1),
        saved_query_id: z.union([z.string(), z.number()]).optional(),
        run_with_liquid: z.boolean().optional(),
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "POST",
        `/accounts/${accountId}/query_executions`,
        {},
        {
          query_execution: {
            query: args.query,
            saved_query_id: args.saved_query_id ?? null,
            run_with_liquid: args.run_with_liquid ?? false,
          },
        },
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "create_statement_execution",
    {
      title: "Run a DML or DDL statement",
      annotations: destructiveAnnotations,
      description:
        "POST /accounts/:account_id/statement_executions: run one DML or DDL statement on BigQuery (INSERT, UPDATE, DELETE, MERGE, CREATE, CREATE OR REPLACE, DROP, ALTER, TRUNCATE). This changes or deletes tables in the client's datasets: show the user the exact SQL and ask before running it, every time. Needs scope run:sql_statements and the manager role or above in the account (contributors get 403 role_not_allowed). GN dry-runs it first and records the statement type, the tables it reads and changes, who asked and when the job started; a SELECT is refused (not_a_statement), and scripts go one statement per call. Poll get_query_execution with the returned id until run_state is done; includeResults: true gives num_dml_affected_rows or ddl_operation_performed.",
      inputSchema: accountOptional.extend({
        query: z.string().min(1),
        run_with_liquid: z.boolean().optional(),
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "POST",
        `/accounts/${accountId}/statement_executions`,
        {},
        {
          query_execution: {
            query: args.query,
            run_with_liquid: args.run_with_liquid ?? false,
          },
        },
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_query_execution",
    {
      title: "Get Query Execution",
      annotations: readAnnotations,
      description:
        "GET /accounts/:account_id/query_executions/:id (also statement executions). Poll until run_state is done; on errored read error_message, fix the SQL and run it again. includeResults: true with row_limit (for example 200) returns the rows; truncated: true means raise row_limit or aggregate more. Scope: run:query_executions or run:sql_statements.",
      inputSchema: accountOptional.extend({
        query_execution_id: z.union([z.string(), z.number()]),
        include: z.enum(["results"]).optional(),
        includeResults: z.boolean().optional(),
        row_limit: z.number().int().positive().optional(),
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/query_executions/${String(args.query_execution_id)}`,
        {
          include: args.include,
          includeResults: args.includeResults,
          row_limit: queryRowLimit(args),
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "cancel_query_execution",
    {
      title: "Cancel Query Execution",
      annotations: destructiveIdempotentAnnotations,
      description: "PATCH /accounts/:account_id/query_executions/:id/cancel. Scope: run:query_executions or run:sql_statements.",
      inputSchema: accountOptional.extend({ query_execution_id: z.union([z.string(), z.number()]) }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "PATCH",
        `/accounts/${accountId}/query_executions/${String(args.query_execution_id)}/cancel`,
        {},
        {},
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "create_dry_run",
    {
      title: "Create Dry Run",
      annotations: readAnnotations,
      description:
        "POST /accounts/:account_id/dry_runs: validate SQL without running it. Dry-run every transformation before handing it off (context TransformationModel with dataset_id; run_with_liquid: true when it has Liquid), then poll get_dry_run. Leave run_with_dependencies off unless the user asks. get_guide(\"transform_authoring\"). Scope: run:dry_runs.",
      inputSchema: accountOptional.extend({
        query: z.string().min(1),
        context: z.enum(["SavedQuery", "TransformationModel", "PrebuiltTransformation", "Alert"]),
        dataset_id: z.union([z.string(), z.number()]).optional(),
        package_version_id: z.union([z.string(), z.number()]).optional(),
        queryable_id: z.union([z.string(), z.number()]).optional(),
        queryable_type: z.string().optional(),
        run_with_dependencies: z.boolean().optional(),
        run_with_liquid: z.boolean().optional(),
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "POST",
        `/accounts/${accountId}/dry_runs`,
        {},
        {
          dry_run: {
            query: args.query,
            context: args.context,
            dataset_id: args.dataset_id ?? null,
            package_version_id: args.package_version_id ?? null,
            queryable_id: args.queryable_id ?? null,
            queryable_type: args.queryable_type ?? null,
            run_with_dependencies: args.run_with_dependencies ?? false,
            run_with_liquid: args.run_with_liquid ?? false,
          },
        },
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_dry_run",
    {
      title: "Get Dry Run",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/dry_runs/:id. Scope: run:dry_runs.",
      inputSchema: accountOptional.extend({ dry_run_id: z.union([z.string(), z.number()]) }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request("GET", `/accounts/${accountId}/dry_runs/${String(args.dry_run_id)}`, {}, undefined, accountId);
    },
  );

  registerTool(
    server,
    config,
    "install_all_paid_pro",
    {
      title: "Install All Paid Pro",
      annotations: writeAnnotations,
      description: "POST /accounts/:account_id/packages/all_paid_pro/install. Scope: run:packages.",
      inputSchema: accountOptional.extend({
        connector_id: z.string().min(1),
        dataset_display_name: z.string().min(1),
        package_version_id: z.union([z.string(), z.number()]).optional(),
        dataset_name: z.string().optional(),
        name_suffix: z.string().optional(),
        hotglue_dataset: z.boolean().optional(),
        stream_token: z.string().optional(),
        idempotency_key: z.string().optional(),
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "POST",
        `/accounts/${accountId}/packages/all_paid_pro/install`,
        {},
        {
          connectorId: args.connector_id,
          datasetDisplayName: args.dataset_display_name,
          packageVersionId: args.package_version_id,
          datasetName: args.dataset_name,
          nameSuffix: args.name_suffix,
          hotglueDataset: args.hotglue_dataset,
          streamToken: args.stream_token,
          idempotencyKey: args.idempotency_key,
        },
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "create_dataset",
    {
      title: "Create Dataset",
      description:
        "POST /accounts/:account_id/datasets. Create a plain client dataset (no package) on one of the account's Fivetran connectors: " +
        "the BigQuery dataset, the account's reader group and the GN dataset. The name is the connector's client prefix plus name_suffix, " +
        "or dataset_name as given. Asking again with the same name returns that dataset (created false). Returns the dataset id, alias " +
        "and full BigQuery id (bigqueryDatasetId). Add models afterwards. Scope: write:datasets.",
      inputSchema: accountOptional.extend({
        connector_id: z.string().min(1),
        display_name: z.string().min(1),
        name_suffix: z.string().optional(),
        dataset_name: z.string().optional(),
      }),
      annotations: writeIdempotentAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "POST",
        `/accounts/${accountId}/datasets`,
        {},
        {
          connectorId: args.connector_id,
          displayName: args.display_name,
          nameSuffix: args.name_suffix,
          datasetName: args.dataset_name,
        },
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_package_install",
    {
      title: "Get Package Install",
      annotations: readAnnotations,
      description: "GET /accounts/:account_id/package_installs/:id. Scope: run:packages.",
      inputSchema: accountOptional.extend({ package_install_id: z.union([z.string(), z.number()]) }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/package_installs/${String(args.package_install_id)}`,
        {},
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "create_dataset_bundle_export",
    {
      title: "Create Dataset Bundle Export",
      annotations: writeAnnotations,
      description:
        "POST /accounts/:account_id/datasets/:dataset_id/bundle_exports. Rarely needed: get_dataset_context(includeSql: true) covers schema and SQL. Use it for raw Liquid templates (a compile_error) or the full client config. The downloadUrl expires in about 15 minutes. get_guide(\"dataset_export\"). Scope: run:dataset_bundle_exports.",
      inputSchema: accountOptional.extend({
        dataset_id: z.union([z.string(), z.number()]),
        idempotency_key: z.string().optional(),
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "POST",
        `/accounts/${accountId}/datasets/${String(args.dataset_id)}/bundle_exports`,
        {},
        {
          bundleExport: {
            idempotencyKey: args.idempotency_key,
          },
        },
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_dataset_bundle_export",
    {
      title: "Get Dataset Bundle Export",
      annotations: readAnnotations,
      description:
        "GET /accounts/:account_id/datasets/:dataset_id/bundle_exports/:id. Scope: run:dataset_bundle_exports.",
      inputSchema: accountOptional.extend({
        dataset_id: z.union([z.string(), z.number()]),
        bundle_export_id: z.union([z.string(), z.number()]),
      }),
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/datasets/${String(args.dataset_id)}/bundle_exports/${String(args.bundle_export_id)}`,
        {},
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "list_report_templates",
    {
      title: "List Report Templates",
      description:
        "GET /accounts/:account_id/report_templates. Check these before building a report from scratch. get_guide(\"report_workflow\"). Scope: read:report_templates.",
      inputSchema: accountOptional.extend({
        page: z.number().int().positive().optional(),
        per_page: z.number().int().positive().optional(),
      }),
      annotations: readAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/report_templates`,
        { page: args.page, per_page: args.per_page },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_report_template",
    {
      title: "Get Report Template",
      description: "GET /accounts/:account_id/report_templates/:id. Scope: read:report_templates.",
      inputSchema: accountOptional.extend({ report_template_id: idField }),
      annotations: readAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/report_templates/${String(args.report_template_id)}`,
        {},
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "create_report_template",
    {
      title: "Create Report Template",
      description:
        "POST /accounts/:account_id/report_templates. Scope: write:report_templates. Requires explicit user approval.",
      inputSchema: accountOptional.extend(reportTemplatePayload),
      annotations: writeAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request("POST", `/accounts/${accountId}/report_templates`, {}, reportTemplateBody(args), accountId);
    },
  );

  registerTool(
    server,
    config,
    "update_report_template",
    {
      title: "Update Report Template",
      description:
        "PATCH /accounts/:account_id/report_templates/:id. Scope: write:report_templates. Requires explicit user approval.",
      inputSchema: accountOptional.extend({
        report_template_id: idField,
        ...reportTemplatePayload,
      }),
      annotations: destructiveIdempotentAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "PATCH",
        `/accounts/${accountId}/report_templates/${String(args.report_template_id)}`,
        {},
        reportTemplateBody(args),
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "list_report_specs",
    {
      title: "List Report Specs",
      description: "GET /accounts/:account_id/report_specs. deleted: true lists deleted specs (restore_report_spec brings one back). Scope: read:report_specs.",
      inputSchema: accountOptional.extend({
        dataset_id: idField.optional(),
        resolved: z.boolean().optional(),
        deleted: z.boolean().optional(),
        page: z.number().int().positive().optional(),
        per_page: z.number().int().positive().optional(),
      }),
      annotations: readAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/report_specs`,
        {
          dataset_id: args.dataset_id,
          resolved: args.resolved,
          deleted: args.deleted ? "true" : undefined,
          page: args.page,
          per_page: args.per_page,
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_report_spec",
    {
      title: "Get Report Spec",
      description:
        "GET /accounts/:account_id/report_specs/:id. Scope: read:report_specs. Returns resolved spec by default.",
      inputSchema: accountOptional.extend({
        report_spec_id: idField,
        resolved: z.boolean().optional(),
      }),
      annotations: readAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/report_specs/${String(args.report_spec_id)}`,
        { resolved: args.resolved },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "create_report_spec",
    {
      title: "Create Report Spec",
      description:
        "POST /accounts/:account_id/report_specs. Scope: write:report_specs. Requires explicit user approval.",
      inputSchema: accountOptional.extend(reportSpecPayload),
      annotations: writeAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request("POST", `/accounts/${accountId}/report_specs`, {}, reportSpecBody(args), accountId);
    },
  );

  registerTool(
    server,
    config,
    "update_report_spec",
    {
      title: "Update Report Spec",
      description:
        "PATCH /accounts/:account_id/report_specs/:id. Scope: write:report_specs. Requires explicit user approval.",
      inputSchema: accountOptional.extend({
        report_spec_id: idField,
        ...reportSpecPayload,
      }),
      annotations: destructiveIdempotentAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "PATCH",
        `/accounts/${accountId}/report_specs/${String(args.report_spec_id)}`,
        {},
        reportSpecBody(args),
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "run_report_spec",
    {
      title: "Run Report Spec",
      description:
        "POST /accounts/:account_id/report_specs/:report_spec_id/runs. Scope: run:reports. Requires explicit user approval.",
      inputSchema: accountOptional.extend({
        report_spec_id: idField,
        idempotency_key: z.string().optional(),
      }),
      annotations: writeAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "POST",
        `/accounts/${accountId}/report_specs/${String(args.report_spec_id)}/runs`,
        {},
        { reportRun: { idempotencyKey: args.idempotency_key } },
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_report_run",
    {
      title: "Get Report Run",
      description: "GET /accounts/:account_id/report_runs/:id. Scope: read:report_runs.",
      inputSchema: accountOptional.extend({ report_run_id: idField }),
      annotations: readAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request("GET", `/accounts/${accountId}/report_runs/${String(args.report_run_id)}`, {}, undefined, accountId);
    },
  );

  registerTool(
    server,
    config,
    "cancel_report_run",
    {
      title: "Cancel Report Run",
      description: "PATCH /accounts/:account_id/report_runs/:id/cancel. Scope: run:reports.",
      inputSchema: accountOptional.extend({ report_run_id: idField }),
      annotations: destructiveIdempotentAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "PATCH",
        `/accounts/${accountId}/report_runs/${String(args.report_run_id)}/cancel`,
        {},
        {},
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "list_published_reports",
    {
      title: "List Published Reports",
      description:
        "GET /accounts/:account_id/published_reports or /accounts/:account_id/report_specs/:report_spec_id/published_reports. Scope: read:published_reports.",
      inputSchema: accountOptional.extend({
        report_spec_id: idField.optional(),
        dataset_id: idField.optional(),
        page: z.number().int().positive().optional(),
        per_page: z.number().int().positive().optional(),
      }),
      annotations: readAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      const path =
        args.report_spec_id === undefined
          ? `/accounts/${accountId}/published_reports`
          : `/accounts/${accountId}/report_specs/${String(args.report_spec_id)}/published_reports`;
      return request(
        "GET",
        path,
        {
          dataset_id: args.dataset_id,
          page: args.page,
          per_page: args.per_page,
        },
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_published_report",
    {
      title: "Get Published Report",
      description: "GET /accounts/:account_id/published_reports/:id. Scope: read:published_reports.",
      inputSchema: accountOptional.extend({ published_report_id: idField }),
      annotations: readAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request(
        "GET",
        `/accounts/${accountId}/published_reports/${String(args.published_report_id)}`,
        {},
        undefined,
        accountId,
      );
    },
  );

  registerTool(
    server,
    config,
    "get_brand_kit",
    {
      title: "Get Brand Kit",
      description: "GET /accounts/:account_id/brand_kit. Scope: read:brand_kits.",
      inputSchema: accountOptional,
      annotations: readAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request("GET", `/accounts/${accountId}/brand_kit`, {}, undefined, accountId);
    },
  );

  registerTool(
    server,
    config,
    "update_brand_kit",
    {
      title: "Update Brand Kit",
      description:
        "PUT /accounts/:account_id/brand_kit. Scope: write:brand_kits. Send only brand tokens (colors, fonts, logo URL), not component code, HTML or scripts (refused). Confirm the colors with the user and get their yes first.",
      inputSchema: accountOptional.extend({ brandKit: jsonObject }),
      annotations: destructiveIdempotentAnnotations,
    },
    async (args, request) => {
      const accountId = normalizeAccountId(args.account_id);
      return request("PUT", `/accounts/${accountId}/brand_kit`, {}, { brandKit: args.brandKit }, accountId);
    },
  );

  registerPrompts(server);

  return server;
}

export async function startServer() {
  const config = getConfig();
  const server = createServer({ ...config, profile: config.rootProfile === "client" ? "client" : "support" });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;

  try {
    const invokedPath = fs.realpathSync(process.argv[1]);
    const modulePath = fs.realpathSync(fileURLToPath(import.meta.url));
    return invokedPath === modulePath;
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  await startServer();
}
