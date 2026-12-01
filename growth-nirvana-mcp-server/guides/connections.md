---
title: Connect sources and manage connectors
description: Connect a source to BigQuery (Aria), read and change connectors, add accounts, run or cancel syncs, check jobs and undo connector changes, safely.
---

# Connect sources and manage connectors

## Rules

- **Show the plan, get a yes.** Adding accounts, changing settings, running or killing a sync, deleting a connection: say exactly what will change (connector, ids, dates) and wait for the user's explicit yes.
- **Never print credentials.** `get_connector_linked_source` returns the full config, including API keys, developer tokens and client secrets. Read only the field you need (usually the account list) and never repeat, quote, summarize or store anything else from it.
- **Never put a secret in config.** `aria_connector_command` refuses it (`secret_in_config`). Use `request_credentials`, so the person types the login on the runner's one-time page. Links are shown once: pass them on, don't store them.
- **The saved account list is also the allowlist** for live API calls (`platform_request`), and it drives the sync: adding an account starts syncing it.
- **Snapshot before you change.** Every linked-source update records a snapshot; note its id so `restore_connector_linked_source` can undo it.
- Say which client account and connector you used.

## Find the connector

`list_connectors(account_id, provider?: fivetran | hotglue | aria, q?)` -> ids like `hotglue_95`, `aria_101`, `fivetran_…`. `get_connector(account_id, connector_id)`: status, the `platform` block (which live API it reaches and `platform.accounts`, the accounts its login can see) and, for Aria, the run status, schedule, accounts and streams.

## Connect a new source (Aria)

`aria_connector_command(account_id, command, ...)`. The setup steps, settings and every table and column of each source: https://docs.growthnirvana.com (one source as JSON: https://docs.growthnirvana.com/api/connectors/<slug>.json).

1. `list_connector_types` (`source_name` or `connector_key` optional): each kind's `sign_in` (`oauth` | `credential` | `inbox` | `none` | `imported`), `next_step`, `required_settings`, streams, and with one kind its `config_schema`.
2. `create_connection` (`source_name`, `name`, `start_date`, `config` in runner shape) -> `connector_id` `aria_{id}` and `next_step`.
3. The sign-in: `start_authorization` (oauth; an `authorization_url` the user opens or sends to whoever holds the login; no GN login needed, valid 7 days, shown once), `request_credentials` (credential; a one-time `credentials_url`), `get_inbox_address` (inbox; the address to send report emails to); Google Sheets: share each sheet with `share_with_email`.
4. `configure_connection` (config keys to set, or `null` to remove; `streams`, `all_streams`, `start_date`, `name`; keeps the rest).
5. `set_schedule` (`cron`, `timezone`, `enabled`) and `set_run_after` (`dataset_id`, `connection_id` or `null`): the dataset runs after each sync that loaded rows. Or `run_after_dataset_id` instead of `connection_id`: its own models run after each successful run of that dataset.

`get_connection` shows config without secrets, `signed_in`, `auth_status`, streams, schedule, last runs and datasets that run after it. `delete_connection` is Growth Nirvana only: a client who wants a connection deleted asks Growth Nirvana. It deletes it on the runner and in GN, keeping its BigQuery data; refused while a sync runs.

### New connector or sign in again?

- **New connector:** the account doesn't have this source (or needs a second login for it): steps 1-5 above.
- **Sign in again:** a connection exists but its sign-in expired or was revoked (`get_connection`: `signed_in` false, state `reconnect`), or the user wants another login. Don't create a new connection: `start_authorization` with its `connection_id` (`sign_in_again` true). It keeps the connection's settings, streams, accounts, schedule and BigQuery data; only the login is replaced.

### Who can

- Client users do this for their own account (one they're a member of), with the same rights GN's connection pages give them: in accounts that connect only through Aria, managers, admins and owners. Deleting a connection is Growth Nirvana only. GN support can do everything in any account.
- `not_allowed`: their role can't; the message says who can. Pass it on; don't retry.
- `aria_not_enabled`: Aria connections aren't turned on for the account; the user asks Growth Nirvana.
- `insufficient_scope`: the sign-in didn't tick `write:aria_connections`; reconnect Growth Nirvana and tick "Add and set up data connections, and make their sign-in links".

Scopes: `read:aria_connections` (reads), `write:aria_connections` (writes). GN support only: `check_hotglue_sign_in` / `copy_hotglue_sign_in` (`write:aria_hotglue_sign_in_copy`).

After a new connection syncs, a reporting dataset can be added with `install_all_paid_pro` (ad platforms) or `create_dataset` (a plain dataset).

## Add accounts to an existing connector

1. `get_connector_linked_source(account_id, connector_id)`: read only the account field; split on commas and trim.
2. Check the login can see each new account (`get_connector` -> `platform.accounts`, or a live call per get_guide("platform_requests")).
3. Show the plan, get a yes, then `add_connector_accounts(account_id, connector_id, accounts)`.
4. Re-read the account list and report the snapshot id. Undo: `list_connector_linked_source_snapshots` -> `restore_connector_linked_source`.

## Run, watch and stop syncs

- `run_connector_job(account_id, connector_id, ...)`. Hotglue: optional overrides for this run only (start/end dates, selected tables). Aria: `accounts` (some of the connection's), `streams`, `override_start_date` / `override_end_date` (re-sync that range), `transform_only`. Scope `write:hotglue_connections`.
- `list_connector_jobs(account_id, connector_id)`: newest first, with status, times, errors, rows.
- `kill_connector_job`: only with the user's yes.
- `hotglue_connector_command`: `get_schedule` / `set_schedule` (UTC cron), `trigger_sync`, `start_authorization` (TikTok, Microsoft Ads), Google Ads account scouting and approvals.

After a sync, the dataset's models must run before new numbers show in reports. Check with a freshness query (get_guide("bundle_query")).
