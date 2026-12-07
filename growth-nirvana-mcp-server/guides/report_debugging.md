---
title: Debug a report's missing or wrong data
description: A client report (Looker Studio, Data Studio, GN Reports) is missing data or shows wrong numbers. Trace it through connector, sync jobs, warehouse and the platform's live API, find when it broke, fix it and confirm.
---

# Debug a report's missing or wrong data

"The Microsoft data stopped pulling", "this dashboard is missing October", "Meta spend looks too low". The report shows the symptom; Growth Nirvana shows the cause. The usual cause is a connector whose sync broke: a sign-in that expired or was revoked, an account dropped from the connector's list, or a sync that has failed for weeks without anyone noticing.

## 1. Pin down the symptom

Ask only what's missing: which client (account), which report (link or name), which platform or section, which dates, and what they expected (a number from the platform, last month's report or their own commentary). Note the report's "Data Last Updated" if they can see it.

You don't need to open the report. If you can open it in a browser, the user signs in to it themselves; never type a password or save a session. Viewers can't see a Looker Studio report's data sources, so match its fields to warehouse tables instead (`search_warehouse_tables`, `search_dataset_contexts`).

## 2. Find the connector the report reads from

- `list_connectors(account_id, q: "<platform>")` lists every connector for that platform: Fivetran, Hotglue and Aria. There can be several (an old Fivetran one, an unfinished one, the live one). Fix the one the report's dataset reads from: `get_dataset_context(account_id, datasetId)` -> `platforms` and `modelGraph` show which.
- Aria (`aria_{id}`): `get_connection(account_id, connection_id)` gives `signed_in`, `auth_status`, the last runs and their errors.
- Hotglue (`hotglue_{id}`): `get_connector` gives `lastSyncedAt` and the sync state.<!-- support --> Never print credentials; from `get_connector_linked_source` read only the account list.<!-- /support -->
- The client may have its own connector map: check get_guide("index", account_id) and read it first.

## 3. Find when it stopped

- Aria: `list_connection_runs(account_id, connection_id)` (newest first) with status, times, rows and errors.
<!-- support -->
- Hotglue: `list_connector_jobs(account_id, connector_id, count: 40)`, then page back with `from` / `to` until you find the **last successful job**. The first failure after it is when the data stopped.
<!-- /support -->
<!-- client -->
- Hotglue: `get_connector` gives `lastSyncedAt`; for its job history, ask Growth Nirvana support.
<!-- /client -->

Read the error:

| Error | Meaning | Fix |
|---|---|---|
| `invalid_grant`, `refresh_token ... not valid`, `reconnect_required`, `signed_in: false` | The sign-in is dead | Sign in again (step 5) |
| `account_out_of_scope`, 403 on one account | The account isn't in the connector's list, or the login lost access to it | Add the account (get_guide("connections")) or have the client grant access again |
| `DISCOVER_FAILED` with no auth message, a tap or schema error | A connector problem | Pass it to Growth Nirvana support with the job or run id |
| Runs succeed with 0 rows | Nothing to sync, or the account isn't selected | Check the account list and streams |

If every run succeeded, the gap is downstream: the dataset's models may not have run since the sync, or the report filters it out.

## 4. Confirm with numbers

- Warehouse: the latest date with data for each platform (`create_query_execution` + `get_query_execution`):

```sql
SELECT channel, MAX(date) AS last_date, MAX(IF(_cost > 0, date, NULL)) AS last_date_with_spend
FROM `<bqDataset>.combined_report`
GROUP BY 1 ORDER BY 1
```

- Platform: the true total for the period with `run_platform_request` (get_guide("platform_requests")). It fails too when the sign-in is dead; that confirms the cause.
- Compare the three: what the report shows, what the warehouse has, what the platform says. A report far below the platform, with the warehouse stopping on the day the sync broke, confirms it.

## 5. Fix

Each fix changes something: show the plan and get the user's explicit yes first.

- **Dead sign-in, Aria:** `start_sign_in(account_id, connection_id, kind: "oauth")` gives a link for whoever holds the platform login (shown once; pass it on). It keeps the connection's settings, accounts and data. Don't create a new connection.
- **Dead sign-in, Hotglue:** <!-- support -->the user reconnects it on the connection's page in Growth Nirvana with the login that manages the client's ad account. For TikTok and Microsoft Ads, `hotglue_connector_command` `start_authorization` gives a link.<!-- /support --><!-- client -->ask Growth Nirvana support to reconnect it, or connect the source again through Aria (get_guide("connections")).<!-- /client -->
- **Missing account:** <!-- support -->get_guide("connections"), "Add accounts to an existing connector".<!-- /support --><!-- client -->`set_connection_accounts` (get_guide("connections")).<!-- /client -->
- **Re-sync the gap** from the last good day: Aria `backfill_connection(connection_id, start_date, end_date?)`<!-- support -->; Hotglue `run_connector_job` with a start date override<!-- /support -->. Watch `list_connection_runs`<!-- support --> / `list_connector_jobs`<!-- /support --> until it completes.
- **Then the models:** the dataset's models must run before the report changes (they run after each sync when the dataset is set to run after the connection; `get_connection` shows which datasets do). Run the freshness query again.

## 6. Report back

Answer first: the cause, when it started (last good sync -> first failure), what the report showed against the true number, the fix and whether it is confirmed. One small table at most. Draft the client reply if asked.

## Gotchas

- Hotglue syncs about twice a day; a run of failed jobs can go unnoticed for weeks.
- Report tools cache data: Looker Studio's "Data Last Updated" can lag the warehouse, and a viewer can refresh it from the report's menu.
- The most recent day or two can be low on every platform (late attribution). Compare complete days.
