---
title: Write and validate transformation SQL
description: Draft or edit a dataset's transformation models (combined_report variants, new marts), validate them with a dry run, save them, undo model changes and change package versions.
---

# Write and validate transformation SQL

## Rules

- **Dry-run before every handoff.** `create_dry_run` then `get_dry_run` until it succeeds. Never hand off SQL that hasn't passed.
- **Never execute transformation SQL.** Don't send it to `create_query_execution` unless the user asks to run it as a one-off analysis query. Hand it off as "ready for upload".
- **Don't remove or rename output columns.** Dashboards (Looker Studio and others) bind to column names. Only add.
- Dry runs check one model at a time. Don't use `run_with_dependencies` unless the user asks.

## 1. Load the context with SQL

`get_dataset_context(account_id, datasetId, includeSql: true)`. In `data.compiledSql.<slug>`: `sql` (rendered, runnable), `compiled` (true when Liquid was rendered), `compile_error` (set when rendering failed; then export the bundle for the raw template, get_guide("dataset_export")). `list_dataset_transformation_models` / `get_dataset_transformation_model` give the stored model and its id.

## 2. Pick the target

| Goal | Model |
|---|---|
| New paid media metric | `combined_report` |
| Funnel metric | `combined_report_ff` |
| New custom output | a new slug reading `{{ models.self.combined_report }}` |
| Budget or pacing change | `pacing_report` |

Keep each variant's meaning unless the user asks to change it.

## 3. Conventions

- BigQuery standard SQL.
- `SAFE_DIVIDE(a, NULLIF(b, 0))` for every ratio; never a bare `/`.
- Spend is `_cost` in the combined_report family. `ROUND(..., 2)` for money and ratios.
- Keep the standard dimensions: `date`, `channel`, `campaign_name`, `campaign_id`, `account_id`, `account_name`.
- Keep the `_ff` channel renames:

```sql
CASE WHEN channel = 'Facebook' THEN 'Meta'
     WHEN channel = 'Microsoft' THEN 'Bing'
     WHEN channel = 'Twitter' THEN 'X'
     ELSE channel END AS channel
```

- Reference other models with `{{ models.self.<slug> }}`; config variables with `{{ vars.<model>.<key> }}`, for example `WHERE channel IN ({{ vars.combined_report.channels | join: ',' }})`. Match the style the dataset's other models use (`compiledSql`, or the raw templates in a bundle).
- **Labels shared across models** (a campaign name to its programme, a source to a channel group): use a custom dimension, `{{ dimensions.<name> }}(column)`, never a CASE copied into each model. `list_custom_dimensions` shows what exists. For a new one: `create_custom_dimension` with rules written against the column's real values (`preview_custom_dimension` labels a list of them), then `publish_custom_dimension` with the user's yes. A model can only call a published dimension; the dry run says so otherwise.
- Read the current model's SQL in full before editing, and keep its channel renames and taxonomy logic unless the user asks to change them.

## 4. Dry run (never skip)

```
create_dry_run(account_id, query: "<SQL>", context: "TransformationModel", dataset_id, queryable_id?: <model id>, run_with_liquid: true)
get_dry_run(account_id, dry_run_id)    -> success | failed with error_message
```

Use `run_with_liquid: true` when the SQL has Liquid (`{{ }}`, `{% %}`). On failure read `error_message`, fix and dry-run again. If it passes but the logic looks off, run a small diagnostic query on the affected columns.

## Fixes

| Symptom | Fix |
|---|---|
| `compile_error` on the model | Export the bundle for the raw Liquid template (get_guide("dataset_export")). |
| Missing column | Check `data.tables.<slug>.fields`: a field that isn't there isn't in that model. You may be reading a `combined_report` column from another variant. |
| Liquid variable error | Compare with the variables the dataset's other models use; the variable must exist in the dataset's client config (`get_dataset_client_config`). |
| Column name conflict | Check `fields` for the name before adding an alias. |
| Passes but the numbers look off | Run a small diagnostic query on the affected columns before calling it ready. |

## 5. Hand off or save

Give the user: the dataset and model slug, what changed and why (a short SQL diff), the `dry_run_id` and its status, and any assumptions. Save it only with their explicit yes: `update_transformation_model(dataset_id, transformation_model_id, query, ...)` or `create_transformation_model(dataset_id, name, query, ...)` (scope `write:transformation_models`). Otherwise end with **"Ready for upload. Do not execute directly."**

## Run and check

After a save, with the user's yes: `run_transformation_model(data_transformation_id, run_dependencies?)` builds one model (its `data_transformation_id` comes from `get_dataset_transformation_model`), or `run_dataset(dataset_id)` builds the whole dataset. Poll `get_run(run_id)` until `succeeded`, `failed` (read `failureReason`) or `skipped` (`skipReason`). `list_model_runs(data_transformation_id)` shows past runs; `cancel_dataset_run(dataset_id)` stops a dataset's runs. Scope `run:data_transformation_executions`.

## Undo a model change

- Every update is a version: `list_transformation_model_versions(dataset_id, transformation_model_id, include_state?)` shows who changed what; `revert_transformation_model(..., version_id)` puts the SQL and settings back as they were right after that version (the revert is a new version).
- `delete_transformation_model` stops the model building; it and its BigQuery table are kept 30 days. `list_dataset_transformation_models(dataset_id, deleted: true)` lists them; `restore_transformation_model` brings one back until its `purge_at`.

## Packages (All Paid Pro and others)

Installing a package, changing its version, rolling back, uninstalling and restoring: get_guide("packages"). A version change overwrites edits made to package models in the dataset, so a lasting change to a package model belongs in a new model that reads it.

## Examples

Add CPM to `combined_report_ff`:

```sql
SELECT *, ROUND(SAFE_DIVIDE(_cost * 1000, NULLIF(_impressions, 0)), 2) AS cpm
FROM {{ models.self.combined_report_ff_base }}
```

A weekly rollup mart:

```sql
SELECT DATE_TRUNC(date, WEEK) AS week_start, channel,
  ROUND(SUM(_cost), 2) AS spend, SUM(_clicks) AS clicks, SUM(_conversions) AS conversions,
  ROUND(SAFE_DIVIDE(SUM(_cost), NULLIF(SUM(_conversions), 0)), 2) AS cpa
FROM {{ models.self.combined_report }}
WHERE channel IS NOT NULL
GROUP BY 1, 2
```

Brand campaigns only:

```sql
SELECT * FROM {{ models.self.combined_report }} WHERE LOWER(campaign_name) LIKE '%brand%'
```

<!-- support -->
Related: get_guide("scd_to_merge") for SCD Type 2 models, get_guide("fivetran_to_hotglue") for package models moving off Fivetran.
<!-- /support -->
