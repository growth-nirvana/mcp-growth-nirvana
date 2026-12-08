# Growth Nirvana Rails MCP Server

External MCP server for Growth Nirvana Rails MCP endpoints. It supports a hosted Claude connector over Streamable HTTP with user-delegated OAuth, while preserving the existing API-key mode for BFF/server-to-server workflows.

## Requirements

- Node `v20.19.1`
- `pnpm`

## Setup

```bash
nvm use v20.19.1
pnpm install
```

Environment variables:

- `MCP_AUTH_MODE` (optional, default `internal`): set to `oauth` for the hosted Claude connector.
- `GN_RAILS_BASE_URL` (optional): Rails host URL (default `https://app.growthnirvana.com`).
- `MCP_PUBLIC_BASE_URL` (optional): public MCP server origin for OAuth metadata (default `http://localhost:3000`).
- `MCP_RESOURCE_PATH` (optional): public MCP resource path (default `/mcp`).
- `MCP_ROOT_PROFILE` (optional, default `full`): what `/mcp` serves. `full` is every tool with no GN-support check (as before the split); `client` makes `/mcp` the client server. See "Support and client servers".
- `GN_INTERNAL_API_KEY` (required for internal mode): plaintext key issued by `APIClientKey.issue!`.
- `GROWTH_NIRVANA_API_KEY` and `GROWTH_NIRVANA_BASE_URL` remain supported as legacy fallbacks.
  - The server automatically appends `/api/v1/mcp` if missing.
- `GROWTH_NIRVANA_TIMEOUT_MS` (optional, default `15000`)
- `GROWTH_NIRVANA_MAX_RETRIES` (optional, default `3`)

## Run and test

```bash
pnpm start
pnpm start:http
pnpm check
pnpm test
```

`pnpm start` runs the existing stdio server. `pnpm start:http` runs the Streamable HTTP server locally on `PORT` or `3000`.

## Hosted Claude OAuth Flow

For Claude, deploy the HTTP entrypoint and set:

```text
MCP_AUTH_MODE=oauth
GN_RAILS_BASE_URL=https://app.growthnirvana.com
MCP_PUBLIC_BASE_URL=https://mcp.growthnirvana.com
MCP_RESOURCE_PATH=/mcp
```

The server exposes:

- `POST /mcp`
- `GET /.well-known/oauth-protected-resource`
- `GET /.well-known/oauth-protected-resource/mcp`

Unauthenticated MCP requests return `401` with:

```http
WWW-Authenticate: Bearer resource_metadata="https://mcp.growthnirvana.com/.well-known/oauth-protected-resource/mcp"
```

Claude discovers Growth Nirvana Rails from the protected-resource metadata, completes the Doorkeeper authorization-code + PKCE flow there, then calls this MCP server with `Authorization: Bearer <oauth_access_token>`. The MCP server forwards that bearer token to Rails MCP endpoints and does not store user tokens.

Rails must also expose authorization-server metadata at `GET /.well-known/oauth-authorization-server` and enforce OAuth activity, scopes, account binding, and revocation.

### Support and client servers

One codebase serves two MCP servers (src/profiles.js, src/endpoints.js):

| Path | Tools | Who |
|---|---|---|
| `/support/mcp` | every tool | GN support only: each request asks GN `GET /api/v1/mcp/me` and needs `data.gn_support: true` (a yes is kept a minute per token). Anyone else gets `403 gn_support_only`; a token GN rejects gets `401`. |
| `/client/mcp` | the client server: every tool but `STAFF_ONLY_TOOLS` (Hotglue tools, `aria_connector_command`, `search_accounts`), without the support-only guides (`fivetran_to_hotglue`, `scd_to_merge`) and guide passages | any sign-in (temporary path for testing) |
| `/mcp` | `MCP_ROOT_PROFILE=full` (default): every tool, no support check. `client`: the client server | any sign-in |

Each path is its own OAuth protected resource: `GET /.well-known/oauth-protected-resource/support/mcp` and `.../client/mcp` advertise that path as `resource`, and a `401` points at that path's metadata. In guides, `<!-- support -->...<!-- /support -->` and `<!-- client -->...<!-- /client -->` (whole lines or inside a line) mark text only one server shows.

### One sign-in, all of a user's accounts

A Claude sign-in belongs to the user, not to one account (growth-nirvana-ui #3606):

- At consent the user picks **All my accounts** (default) or one account. Write and run permissions are unticked boxes; reads are always granted.
- Every tool takes `account_id`. Rails checks the user's current membership in that account on every call; a non-member gets the same `404` as a missing account. Report viewers and guests get no MCP access.
- `account_id="self"` (the default) works only when the user has exactly one account. Otherwise Rails returns `422 account_required` with the accounts listed, and the tool error says to ask the user which one.
- `list_my_accounts(q?, page?, per_page?)` lists the accounts this sign-in can use as `{id, name, role}`.
- Every account-scoped result carries `account: {id, name}` (from Rails' `X-GN-Account-Id` / `X-GN-Account-Name` headers, sent only after access was granted), so Claude can say which client the data came from.
- A tool that needs a permission the sign-in didn't grant returns `insufficient_scope` with `required_scope`; the user reconnects and ticks it.
- Each Rails call carries `X-MCP-Tool: <tool name>` for the audit log. Tokens are never logged.
- Older one-account sign-ins keep working, limited to their account.

## Internal API-key behavior

In the default `internal` auth mode, each Rails request sends:

- `Authorization: Bearer <api_key>` (preferred)
- `X-API-Key: <api_key>`

Key semantics enforced by Rails:

- master key: can operate across accounts
- client key: restricted to its own account
- account-scoped tools support `account_id="self"` (default when omitted)
- this mode is unchanged by the OAuth multi-account work; results now also carry `account: {id, name}`

## Vercel deployment

This package includes a Vercel serverless entrypoint at `api/mcp.js` and rewrites in `vercel.json` for `/mcp` plus the well-known OAuth metadata paths.

Use Streamable HTTP as the primary transport on Vercel. The implementation is stateless, creates request-scoped MCP transport state, uses JSON responses, and does not use in-memory user sessions or durable OAuth token storage. Avoid SSE-first deployments on Vercel unless you add deliberate external state/resumability support.

## Guides (no skill files to install)

Clients read the server `instructions` from the initialize result: account selection, which tool for which job, the discover -> context -> query -> report workflow and the hard rules. The detail lives in guides:

- `get_guide(topic, account_id?)` returns a guide's full text. `topic: "index"` lists every topic; with `account_id` it also lists that client account's own guides.
- General guides are `guides/*.md` in this package: discover, bundle_query, dataset_export, transform_authoring, report_builder, report_workflow, report_debugging, connections, packages, platform_requests, meta_creatives, fivetran_to_hotglue, scd_to_merge, team, undo. After editing one, run `pnpm guides` to rebuild `src/guides-content.js` (a test fails while they differ). A deploy updates them for everyone.
- A client account's own guides (for example TribalVision's connector map, Aronson's report definitions) live in GN (`config/mcp_guides/accounts/<id>/`) and come from `GET /accounts/:account_id/guides(/:topic)`, which GN serves only to people who can use that account. An unknown topic, or one belonging to another account, gets the same `unknown_guide` error.

Old skill names still work as topics (`growth-nirvana-bundle-query` -> `bundle_query`).
- Prompts (1.16.0, src/prompts.js) are the workflows as slash commands, synced to Claude with the connector: find-client-data, weekly-paid-media-report, connect-a-source, add-a-transformation, install-all-paid-pro, undo-a-change, manage-team, debug-a-report. Each takes optional arguments (account, dataset, dates and so on) and expands to instructions to call get_guide(<topic>) and the account's own guides, so the steps stay in the guides.

## Tool set

Account discovery:

- `list_my_accounts(q?, page?, per_page?)`: the accounts this sign-in (or client key) can use
- `search_accounts(q, page?, per_page?)`: all of Growth Nirvana, master key only

Search and account-scoped tools:

- `browse_dataset_contexts(account_id, page?, perPage?, includeReporting?, includeAdClientDatasets?)`
- `search_dataset_contexts(account_id, q, page?, perPage?)`
- `get_dataset_context(account_id, datasetId, includeSql?, sqlModels?)`
- `suggest_dataset_context(account_id, datasetId)`
- `update_dataset_context(account_id, datasetId, datasetContext)` requires explicit user approval before use
- `list_connectors(account_id, provider?, q?, status?, updated_since?, page?, per_page?)`. `provider` is `fivetran`, `hotglue` or `aria`. Aria rows (`aria_{id}`) carry an `aria` object (run status, schedule, accounts, streams)
- `get_connector(account_id, connector_id)`. `connector_id` may be `hotglue_{id}`, `fivetran_{id}` or `aria_{id}`
- `list_connector_jobs` / `run_connector_job` / `kill_connector_job` with `connector_id: aria_{id}`: the run history; a run with optional `accounts`, `streams`, `override_start_date` / `override_end_date`, `transform_only` (this run only); cancel the running sync
- Connections (Aria), one tool per action (src/connection-tools.js): reads `list_connections`, `get_connection`, `list_connection_runs`, `list_connection_sources`, `get_connection_history`, `get_connection_schedule`; writes `create_connection`, `start_sign_in` (kind `oauth` | `credential` | `inbox`), `set_connection_accounts`, `set_connection_streams`, `update_connection_settings`, `set_connection_schedule`, `set_run_after`, `run_connection`, `pause_connection`, `resume_connection`, `restore_connection`, `revert_connection`; destructive `backfill_connection`, `delete_connection` (pauses; restorable for 30 days; admins and owners), `cancel_run`. Each maps to one `aria_connector_command` command or the connector jobs routes, with the same scopes.
- Packages (src/package-tools.js): `get_dataset_package`, `get_dataset_package_upgrade_plan` (read); `change_dataset_package_version`, `rollback_dataset_package_version`, `uninstall_dataset_package` (destructive; uninstall kept 30 days); `restore_dataset_package`. Transformation models (src/transformation-tools.js): `create_transformation_model`, `update_transformation_model`, `delete_transformation_model` (kept 30 days), `list_transformation_model_versions`, `revert_transformation_model`, `restore_transformation_model`; `list_dataset_transformation_models` with `deleted: true` lists deleted models.
- Undo (src/restore-tools.js): `list_report_spec_versions`, `revert_report_spec`, `delete_report_spec` (destructive; cancels open runs; restorable), `restore_report_spec`; `list_dataset_versions`, `revert_dataset`, `restore_dataset`; `list_account_versions` (`read:activity`), `restore_account` (GN support only, `write:accounts`). `list_report_specs` and `list_datasets` take `deleted: true`. get_guide("undo") covers every revert and restore.
- Organizations and accounts (src/organization-tools.js): `get_my_organization`, `get_organization`, `create_account`, `rename_account`, `archive_account` (destructive; `restore_account` within 30 days). Members (src/member-tools.js): `list_members`, `invite_member`, `set_member_role`, `set_member_switches`, `remove_member` (destructive), `restore_member`. get_guide("team") covers roles and switches.
- Runs (src/run-tools.js): `run_dataset`, `run_transformation_model` (write), `get_run`, `list_model_runs` (read), `cancel_dataset_run` (destructive). Scopes `run:data_transformation_executions` and `read:data_transformations`.
- Hotglue (src/hotglue-tools.js): `delete_hotglue_connection` (destructive, GN support only; `hotglue_connector_command` `delete_connection`). Not reversible; BigQuery data kept unless `drop_bigquery`.
- Usage map (src/usage-tools.js): `get_usage_map`, `list_unused_models` (status `used,upstream` = what must keep working), `get_model_usage` (a model's Looker Studio / Sheets / people readers), `list_connection_usage`; account admins: `set_keep`, `pause_usage_items`, `refresh_usage`. Scopes `read:usage`, `write:usage`; the account needs the usage map turned on (`usage_map_not_enabled`).
- `aria_connector_command(account_id, command, connection_id?, source_name?, connector_key?, name?, start_date?, config?, streams?, all_streams?, cron?, timezone?, enabled?, dataset_id?, run_after_dataset_id?, cron_expression?, hotglue_connection_id?, account_ids?)`: set up an Aria connection from start to finish. `list_connector_types` (how each kind signs in: `oauth` | `credential` | `inbox` | `none` | `imported`, its required settings, streams and config schema) → `create_connection` (`source_name`, `name`, `start_date`, `config` in runner shape) → the sign-in: `start_authorization` (an `authorization_url` anyone the user sends it to opens, 7 days; on an existing connection it signs in again and keeps its settings and data), `request_credentials` (a one-time `credentials_url` where a person types the login on the runner's page), or `get_inbox_address` → `configure_connection` (config keys to set or `null` to remove, `streams`, `all_streams`, `start_date`, `name`; keeps the rest) → `set_schedule`, `set_run_after` (`dataset_id`, `connection_id` or `null`, or `run_after_dataset_id`). `get_connection` / `get_schedule` read. `delete_connection` (`connection_id`; Growth Nirvana only) deletes it on the runner and in GN, keeping its BigQuery dataset; refused while a sync is going. `check_hotglue_sign_in` / `copy_hotglue_sign_in` (GN support only) reuse a Hotglue sign-in (`copy_hotglue_sign_in` with `connection_id`: into that pending connection instead of a new one). Secrets in `config` are refused (`secret_in_config`). Scopes `read:aria_connections` (reads), `write:aria_connections` (writes, for client users on their own account with the rights GN's connection pages give them, and GN support anywhere; otherwise `not_allowed`), `write:aria_hotglue_sign_in_copy` (Hotglue sign-in copy); needs the account's Aria flag (`aria_not_enabled`: ask Growth Nirvana)
- `hotglue_connector_command(account_id, command, connection_id?, provider?, connector_id?, schedule_expression?, state?, accounts?)`: `get_schedule` / `set_schedule` (UTC cron, `ENABLED` | `DISABLED`; returns the schedule read back from Hotglue), `trigger_sync`, `start_authorization` (TikTok, Microsoft Ads), `scout_google_ads_accounts`, `reconcile_google_ads_account_history`, `discover_platform_accounts`, `approve_platform_accounts`, `sync_approved_platform_accounts`. `connection_id` is `hotglue_{id}` or `{id}`. Scope `write:hotglue_connections`
- `platform_request(account_id, platform, method, path, connectorId?, datasetId?, dataset_id?, query?, body?, maxBytes?)` — async queue (202); scope `read:connectors`. `connectorId` is `hotglue_{id}` or `aria_{id}`. `platform` is one of `google_ads`, `meta`, `tiktok`, `microsoft_ads`, `google_analytics_4`, `linkedin_ads`, `hubspot`, `chatgpt_ads`. GA4 paths are relative to the Data or Admin API (for example `POST /properties/{id}:runReport` with `dimensionFilter` in `body`, or `GET /accountSummaries`). LinkedIn Ads paths are Rest.li paths under `/rest/` (for example `GET /rest/adAccounts/{id}/adCampaigns?q=search`, or `GET /rest/adAnalytics?q=analytics&pivot=CAMPAIGN&timeGranularity=DAILY&dateRange=...&accounts=List(urn%3Ali%3AsponsorAccount%3A{id})`); media downloads from `media.licdn.com` need no auth, 10MB max. Useful for checking report numbers against the platform API
- `get_ad_creative_media(account_id, connector_id, ad_ids? | ad_account_id + limit?, effective_status?, include_video_source?)`: Meta ads as the client sees them. Per ad: name, creative id, video_id, primary text, headline, and the creative's 1080x1920 thumbnail (a video's opening frame) as MCP image content. At most 10 ads per call, 3 MB per image and 6 MB of images per result. Every Graph call and fbcdn download is a `platform_request` with its policy checks. `include_video_source` reads each video from its Page (`/{video_id}?fields=source,length,thumbnails`); a sign-in without the Page permissions (Meta #10) gets `video_error: "Sign in again and allow your Page to get video frames."` and the source from the ad account's `/advideos` when it is there. Scope `read:connectors`
- `get_platform_request(account_id, platform_request_id, excludeBody?)` — poll status and vendor response
- `run_platform_request(...)` — same args as `platform_request` plus `max_wait_ms?`, `poll_interval_ms?`; POST then poll until `completed` or `failed`
- `search_datasets(account_id, q, page?, per_page?, updated_since?, type?, enabled?)`
- `list_warehouse_tables(account_id, page?, per_page?, updated_since?, name?, include?)`
- `search_warehouse_tables(account_id, q, page?, per_page?, include?)`
- `get_warehouse_table(account_id, warehouse_table_id, include?)`
- `list_warehouse_fields(account_id, page?, per_page?, updated_since?, name?, include?)`
- `search_warehouse_fields(account_id, q, page?, per_page?, include?)`
- `get_warehouse_field(account_id, warehouse_field_id, include?)`
- `search_transformation_models(account_id, q, dataset_id?, updated_since?, page?, per_page?)`
- `list_datasets(account_id, page?, per_page?, updated_since?, type?, enabled?, include?)`
- `get_dataset(account_id, dataset_id, include?)`
- `list_dataset_warehouse_tables(account_id, dataset_id, page?, per_page?, updated_since?, name?, include?)`
- `get_dataset_warehouse_table(account_id, dataset_id, warehouse_table_id, include?)`
- `list_dataset_warehouse_fields(account_id, dataset_id, warehouse_table_id, page?, per_page?, updated_since?, name?, include?)`
- `get_dataset_warehouse_field(account_id, dataset_id, warehouse_table_id, warehouse_field_id, include?)`
- `list_dataset_transformation_models(account_id, dataset_id, page?, per_page?, updated_since?, folder_id?)`
- `get_dataset_transformation_model(account_id, dataset_id, transformation_model_id)`
- `get_dataset_client_config(account_id, dataset_id)`

Top-level account tools:

- `list_transformation_models(account_id, page?, per_page?, dataset_id?, updated_since?)`
- `get_transformation_model(account_id, transformation_model_id)`
- `list_data_transformations(account_id, page?, per_page?, dataset_id?, active?, updated_since?)`
- `get_data_transformation(account_id, data_transformation_id)`

Async run tools:

- `create_query_execution(account_id, query, saved_query_id?, run_with_liquid?)` (one SELECT; GN refuses anything else)
- `create_statement_execution(account_id, query, run_with_liquid?)` (one DML or DDL statement; needs `run:sql_statements` and the manager role)
- `get_query_execution(account_id, query_execution_id, include?, includeResults?, row_limit?)`
- `cancel_query_execution(account_id, query_execution_id)`
- `create_dry_run(account_id, query, context, dataset_id?, package_version_id?, queryable_id?, queryable_type?, run_with_dependencies?, run_with_liquid?)`
- `get_dry_run(account_id, dry_run_id)`
- `install_all_paid_pro(account_id, connector_id, dataset_display_name, package_version_id?, dataset_name?, name_suffix?, hotglue_dataset?, stream_token?, idempotency_key?)`
- `create_dataset(account_id, connector_id, display_name, name_suffix?, dataset_name?)` (plain client dataset, no package; same name returns the existing one; scope write:datasets)
- `get_package_install(account_id, package_install_id)`
- `create_dataset_bundle_export(account_id, dataset_id, idempotency_key?)`
- `get_dataset_bundle_export(account_id, dataset_id, bundle_export_id)`

Report spec tools:

- `list_report_templates(account_id, page?, per_page?)`
- `get_report_template(account_id, report_template_id)`
- `create_report_template(account_id, queries?, sections?, defaultDateWindow?, brandKit?, schedule?)` requires explicit user approval before use
- `update_report_template(account_id, report_template_id, queries?, sections?, defaultDateWindow?, brandKit?, schedule?)` requires explicit user approval before use
- `list_report_specs(account_id, dataset_id?, resolved?, page?, per_page?)`
- `get_report_spec(account_id, report_spec_id, resolved?)`
- `create_report_spec(account_id, dataset_id, templateId?, queries?, sections?, defaultDateWindow?, brandKit?, schedule?)` requires explicit user approval before use
- `update_report_spec(account_id, report_spec_id, dataset_id?, templateId?, queries?, sections?, defaultDateWindow?, brandKit?, schedule?)` requires explicit user approval before use
- `run_report_spec(account_id, report_spec_id, idempotency_key?)` requires explicit user approval before use
- `get_report_run(account_id, report_run_id)`
- `cancel_report_run(account_id, report_run_id)`
- `list_published_reports(account_id, report_spec_id?, dataset_id?, page?, per_page?)`
- `get_published_report(account_id, published_report_id)`
- `get_brand_kit(account_id)`
- `update_brand_kit(account_id, brandKit)` requires explicit user approval before use

## Scopes

Scopes expected by the tools:

- `read:accounts` (for `search_accounts`; master key flow)
- `read:datasets`
- `read:dataset_contexts`
- `read:warehouse_tables`
- `read:warehouse_fields`
- `read:connectors`
- `read:transformation_models`
- `read:client_dataset_config`
- `read:data_transformations`
- `read:report_templates`
- `write:report_templates`
- `read:report_specs`
- `write:report_specs`
- `run:reports`
- `read:report_runs`
- `read:published_reports`
- `read:brand_kits`
- `write:brand_kits`
- `run:query_executions`
- `run:sql_statements`
- `write:transformation_models`
- `read:activity`
- `write:accounts` (create, rename, archive and restore accounts)
- `read:mcp_users`
- `write:members`
- `run:dry_runs`
- `run:packages`
- `run:dataset_bundle_exports`
- `write:dataset_contexts`
- `write:hotglue_connections` (Hotglue job tools, linked sources and `hotglue_connector_command`)
- `read:aria_connections` / `write:aria_connections` (`aria_connector_command`; writes for client users on their own account, as GN's connection pages allow, and GN support)
- `write:aria_hotglue_sign_in_copy` (`check_hotglue_sign_in` / `copy_hotglue_sign_in`; GN support only)
- `read:*` and `*` wildcard support is server-side
- `run:*` wildcard support is server-side

## Dataset context workflow

Rails OpenAPI docs provide endpoint and response shapes at [Growth Nirvana MCP Swagger UI](https://app.growthnirvana.com/api/docs/mcp/index.html). This README documents MCP tool behavior, scope expectations, and agent workflow.

Dataset context scopes:

| Tool | Rails endpoint | Required scopes |
| --- | --- | --- |
| `browse_dataset_contexts` | `GET /api/v1/mcp/accounts/self/dataset_contexts` | `read:datasets`, `read:dataset_contexts` |
| `search_dataset_contexts` | `GET /api/v1/mcp/accounts/self/dataset_contexts/search` | `read:datasets`, `read:dataset_contexts` |
| `get_dataset_context` | `GET /api/v1/mcp/accounts/self/datasets/:dataset_id/context` | `read:datasets`, `read:dataset_contexts`, `read:warehouse_tables`, `read:transformation_models`, `read:client_dataset_config` |
| `suggest_dataset_context` | `POST /api/v1/mcp/accounts/self/datasets/:dataset_id/context/suggestions` | `read:datasets`, `read:dataset_contexts` |
| `update_dataset_context` | `PATCH /api/v1/mcp/accounts/self/datasets/:dataset_id/context` | `write:dataset_contexts` |

Prefer `browse_dataset_contexts` and `search_dataset_contexts` before raw `list_datasets` when Claude needs to discover the right dataset for a user question. After selecting a likely dataset, use `get_dataset_context` to fetch full markdown guidance, table metadata, model lineage, compiled SQL, and pacing context from Rails.

For a question like “Can you give me performance this week vs last week for Deepgram?”:

1. Call `search_dataset_contexts` with a query such as `Deepgram performance`.
2. Select the best matching dataset context row.
3. Call `get_dataset_context` for that dataset, optionally with `includeSql` and `sqlModels`.
4. Read the markdown guidance to choose the preferred table/model, date field, metrics, and caveats.
5. Use warehouse, dry-run, and query execution tools as needed to inspect schema, validate SQL, and retrieve results.

`suggest_dataset_context` drafts context without saving it. `update_dataset_context` persists changes in Rails and should only be called after explicit user approval.

Use `update_dataset_context` for visibility changes instead of adding separate hide/feature tools. For assistant-authored updates, send `lastEditedBy: "assistant"` in `datasetContext`.

`datasetContext` may include:

- `visibility`: `hidden`, `normal`, or `featured`
- `priority`
- `summary`
- `contextMarkdown`
- `tags`
- `primaryTables`: array of `{ name, reason }` routing hints
- `recommendedQuestions`
- `caveats`
- `lastEditedBy`: `assistant`, `user`, or `system`

## Report spec workflow

Report spec tools let an agent manage reusable account-level templates, dataset-specific report specs, durable report runs, published report metadata, and brand-kit defaults.

Recommended report-authoring flow:

1. Discover the dataset with `search_dataset_contexts`, `get_dataset_context`, and warehouse table/field tools.
2. Read existing report templates with `list_report_templates` and fetch brand defaults with `get_brand_kit`.
3. If brand tokens are missing, inspect public client materials, propose safe palette/logo/font hints, and ask for user approval before `update_brand_kit`.
4. Draft report queries and sections from verified dataset context and schema.
5. Ask for explicit user approval before creating or updating report templates, specs, schedules, brand kits, or runs.
6. Save approved templates/specs with `create_report_template`, `update_report_template`, `create_report_spec`, or `update_report_spec`.
7. Fetch the resolved report spec with `get_report_spec` before execution or explanation.
8. Start a durable run with `run_report_spec`, then poll `get_report_run` until `succeeded`, `failed`, or `cancelled`.
9. Use `list_published_reports` or `get_published_report` when a run produces output metadata.

Report template and spec payloads use structured JSON fields: `queries`, `sections`, `defaultDateWindow`, `brandKit`, and `schedule`. Brand kits are non-executable hints only; do not send React, JavaScript, HTML, arbitrary CSS, or component source.

OAuth users with tokens minted before the report scopes were requested must reauthorize. Older tokens can keep using their existing scopes, but report tools will fail with `missing_scope` until consent includes the new report scopes.

## Response and error handling

Success envelopes are normalized and returned as:

- list: `{ data: [...], meta: { page, per_page, total }, errors: [] }`
- show: `{ data: {...}, errors: [] }`

Error envelope from Rails:

- `{ data: null, errors: [{ code, message }] }`

HTTP status behavior:

- `401`: invalid/missing key (no blind retry)
- `403`: missing scope or forbidden account/key type
- `404`: resource not found
- `422`: invalid query params
- `429` / `5xx`: exponential backoff retries

## Debug logging

Each request logs:

- request URL
- `account_id`
- status code
- Rails `error.code` and `error.message`

## Orchestration guidance

For ambiguous account names in master-key workflows:

1. call `search_accounts("Stackmatix")`
2. present matches and pick `account_id`
3. run account-scoped tools using that `account_id`

Sync strategy:

1. start with `get_dataset(account_id, dataset_id)`
2. fan out to dataset tables/models list tools
3. maintain independent `updated_since` cursors per resource type (datasets, tables, models)
4. page until complete using `page` + `per_page`

Dataset search notes:

- `search_datasets` is account-scoped and searches `name` + `alias_name`
- supports `q` (required), `page`, `per_page`, `updated_since`, `type`, `enabled`
- backend ranking is exact/prefix-first, then broader contains matches

Connector notes:

- `get_connector` accepts `hotglue_456`, `fivetran_123`, or the bare numeric id (`456`). A bare number matches a Hotglue connection first.
- endpoints are metadata/link-first and do not return plaintext secrets/tokens

## Dataset client config payload

`get_dataset_client_config` exposes both:

- `customTransformationsConfig` (raw YAML string)
- `customTransformationsConfigParsed` (parsed object/hash)
