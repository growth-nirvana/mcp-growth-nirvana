---
title: Connect sources and manage connectors
description: Connect a source to BigQuery (Aria), read and change connections, choose accounts and streams, run, backfill or cancel syncs, and undo, delete or restore connections, safely.
---

# Connect sources and manage connectors

## Rules

- **Show the plan, get a yes.** Adding accounts, changing settings, running or killing a sync, deleting a connection: say exactly what will change (connector, ids, dates) and wait for the user's explicit yes.
- **Never print credentials.** Never repeat, quote, summarize or store a login, key or secret.<!-- support --> `get_connector_linked_source` returns the full config, including API keys, developer tokens and client secrets: read only the field you need (usually the account list).<!-- /support -->
- **Never put a secret in config.** It is refused (`secret_in_config`). Use `start_sign_in` with kind `credential`, so the person types the login on the runner's one-time page. Links are shown once: pass them on, don't store them.
- **The saved account list is also the allowlist** for live API calls (`platform_request`), and it drives the sync: adding an account starts syncing it.
<!-- support -->
- **Snapshot before you change.** Every linked-source update records a snapshot; note its id so `restore_connector_linked_source` can undo it.
<!-- /support -->
- Say which client account and connector you used.

## Find the connection

`list_connections(account_id, q?)` -> Aria connections, ids like `aria_101`, with run status, last error, schedule, accounts and streams. `get_connection(account_id, connection_id)`: settings without secrets, `signed_in`, `auth_status`, streams, schedule, last runs and the datasets that run after it. Other providers: `list_connectors(account_id, provider?: fivetran | hotglue | aria, q?)` and `get_connector` (the `platform` block: which live API it reaches and `platform.accounts`).

## Connect a new source (Aria)

The setup steps, settings and every table and column of each source: https://docs.growthnirvana.com (one source as JSON: https://docs.growthnirvana.com/api/connectors/<slug>.json).

1. `list_connection_sources(source_name?)`: each source's `sign_in` (`oauth` | `credential` | `inbox` | `none` | `imported`), `next_step`, `required_settings`, streams, and with one source its `config_schema`.
2. `create_connection(source_name, name, start_date, config)` -> `connector_id` `aria_{id}` and `next_step`.
3. `start_sign_in(connection_id, kind)` by the source's `sign_in`: `oauth` (an `authorization_url` the user opens or sends to whoever holds the login; no GN login needed, valid 7 days, shown once), `credential` (a one-time `credentials_url` to type the login), `inbox` (the address to send report emails to). Google Sheets: share each sheet with `share_with_email`.
4. `set_connection_accounts(connection_id, accounts: "all" | [ids], exclude?)`, `set_connection_streams(connection_id, streams | all_streams: true)`, `update_connection_settings(connection_id, name?, start_date?, config?)` (only the keys given change; `null` removes one).
   - **GA4 custom reports** are `config.reports_list`, the whole list: `[{name, dimensions, metrics, dimensionFilter?, metricFilter?}]` (one time dimension: `date`, `dateHour`, `yearWeek`, `isoYearIsoWeek` or `yearMonth`; at most 9 dimensions and 10 metrics). A filter is a GA4 [FilterExpression](https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/FilterExpression), in the API's JSON (`andGroup`, `fieldName`, `stringFilter`, `matchType`) or the proto field names Hotglue configs use (`and_group`, `field_name`, `string_filter`); both work, and copying a Hotglue report's filter as it is works. Only download events: `"dimensionFilter": {"filter": {"fieldName": "eventName", "stringFilter": {"matchType": "FULL_REGEXP", "value": ".*download.*"}}}`. Combine with `andGroup` / `orGroup` `{"expressions": [...]}` or `notExpression`; `metricFilter` takes `numericFilter` (`{"operation": "GREATER_THAN", "value": {"int64Value": "10"}}`). A report whose fields or filters change is pulled again from the start date (`repulling`); a filter GA4 can't take is refused (`invalid_config`) naming the report.
5. `set_connection_schedule(connection_id, cron, timezone?)` (`enabled` alone turns the current schedule off or on; `cron: ""` removes it; `get_connection_schedule` reads it) and `set_run_after(dataset_id, connection_id | null)`: the dataset runs after each sync that loaded rows. Or `run_after_dataset_id` instead of `connection_id`: its own models run after each successful run of that dataset.

### New connection or sign in again?

- **New connection:** the account doesn't have this source (or needs a second login for it): steps 1-5 above.
- **Sign in again:** a connection exists but its sign-in expired or was revoked (`get_connection`: `signed_in` false, state `reconnect`), or the user wants another login. Don't create a new connection: `start_sign_in` with its `connection_id`. It keeps the connection's settings, streams, accounts, schedule and BigQuery data; only the login is replaced.

### Undo, delete and restore

- Every settings change is a version: `get_connection_history(connection_id)` lists them (who, what changed); `revert_connection(connection_id, version_id)` puts name, settings and schedule back as they were right after that version (the revert is a new version).
- `pause_connection` stops a connection's scheduled syncs and keeps everything else; `resume_connection` turns them back on. Managers and above.
- `delete_connection` pauses the connection; `restore_connection` brings it back with its settings, schedule and history for 30 days, then it is purged. BigQuery data is kept. Refused while a sync runs. Account admins and owners can delete; a manager pauses instead.

### Who can

- Client users do this for their own account (one they're a member of), with the same rights GN's connection pages give them: in accounts that connect only through Aria, managers, admins and owners (deleting: admins and owners). GN support can do everything in any account.
- `not_allowed`: their role can't; the message says who can. Pass it on; don't retry.
- `aria_not_enabled`: Aria connections aren't turned on for the account; the user asks Growth Nirvana.
- `insufficient_scope`: the sign-in didn't tick `write:aria_connections`; reconnect Growth Nirvana and tick "Add and set up data connections, and make their sign-in links".

Scopes: `read:aria_connections` (get_connection, list_connection_sources, get_connection_history, get_connection_schedule), `write:aria_connections` (the other connection changes), `read:connectors` (list_connections, list_connection_runs), `write:hotglue_connections` (run_connection, backfill_connection, cancel_run).<!-- support --> GN support only: `check_hotglue_sign_in` / `copy_hotglue_sign_in` (`aria_connector_command`, `write:aria_hotglue_sign_in_copy`).<!-- /support -->

After a new connection syncs, add reporting: All Paid Pro for ad platforms (get_guide("packages")) or `create_dataset` for a plain dataset.

<!-- support -->
## Add accounts to an existing connector (Hotglue)

1. `get_connector_linked_source(account_id, connector_id)`: read only the account field; split on commas and trim.
2. Check the login can see each new account (`get_connector` -> `platform.accounts`, or a live call per get_guide("platform_requests")).
3. Show the plan, get a yes, then `add_connector_accounts(account_id, connector_id, accounts)`.
4. Re-read the account list and report the snapshot id. Undo: `list_connector_linked_source_snapshots` -> `restore_connector_linked_source`.
<!-- /support -->

## Run, watch and stop syncs

- Aria: `run_connection(connection_id, accounts?, streams?, transform_only?)`; `backfill_connection(connection_id, start_date, end_date?, accounts?, streams?)` re-syncs that range, replacing its data (only with the user's yes); `list_connection_runs(connection_id)`: newest first, with status, times, errors, rows; `cancel_run(connection_id)` only with the user's yes.
<!-- support -->
- Hotglue: `run_connector_job(account_id, connector_id, ...)` (optional overrides for this run only: start/end dates, selected tables), `list_connector_jobs`, `kill_connector_job` (only with the user's yes). Scope `write:hotglue_connections`.
- `hotglue_connector_command`: `get_schedule` / `set_schedule` (UTC cron), `trigger_sync`, `start_authorization` (TikTok, Microsoft Ads), Google Ads account scouting and approvals.
- Removing a Hotglue connection after a switchover (Growth Nirvana support only): first repoint every dataset and model that reads it and verify (below). Then, with the user's yes, `delete_hotglue_connection(connection_id, confirm_name, drop_bigquery?)`. It is not reversible; BigQuery data is kept unless `drop_bigquery`. `still_read` lists the readers: show them and stop. `job_running`: wait for the job to end.
<!-- /support -->

After a sync, the dataset's models must run before new numbers show in reports: `run_dataset(dataset_id)` (with the user's yes) builds them now; follow each returned run with `get_run` until it is succeeded, failed or skipped. Check with a freshness query (get_guide("bundle_query")).

### Verify after a repoint

After a dataset's models are pointed at a different connection (for example from Hotglue to Aria): `run_dataset(dataset_id)`, poll `get_run` for each run id until all are done (`failed`: read `failureReason`), then compare the key numbers (spend, clicks, conversions by day and channel) for the same dates before and after, and against the platform (get_guide("platform_requests")). Report any difference before calling it done. A report missing data or a sync that keeps failing: get_guide("report_debugging").
