---
title: Find a dataset and load its context
description: Resolve a client name to a dataset_id, then load schema, compiled SQL, coverage and caveats in one call. Start here when you don't have a dataset_id yet.
---

# Find a dataset and load its context

Every data task starts with two calls. No bundle download is needed.

```
1. search_dataset_contexts(account_id, q: "<client name or keyword>")   -> dataset_id
2. get_dataset_context(account_id, datasetId, includeSql: true)         -> schema, SQL, coverage, caveats
```

After these two you have what you need to write correct SQL. Don't make extra schema or field lookups.

## Step 0: the account

Pass `account_id` on every call. If the user hasn't named the client account, call `list_my_accounts`; with more than one account, ask which one. Never guess, and never mix two accounts in one answer unless asked to compare. Then `get_guide("index", account_id)`: if the client account has its own guides (its client list, metric definitions, connector map), read the ones that fit; they take precedence for that client.

## Step 1: search for the dataset

`search_dataset_contexts(account_id, q)`. With no results, browse the catalog: `browse_dataset_contexts(account_id, includeAdClientDatasets: true, perPage: 25)`.

Match on `displayName` first, then `tags`. Keep:
- `dataset.id`: the `dataset_id` (or `datasetId`) for every later tool
- `dataset.displayName`: the label you show the user

If several datasets fit, ask the user which one.

## Step 2: load the full context

`get_dataset_context(account_id, datasetId, includeSql: true)`. Keys are camelCase:

```
data.meta
  .datasetId, .displayName, .accountName
  .bqDataset        -> the full BigQuery dataset name to put in SQL
  .timezone         -> for date filters
data.context
  .summary
  .caveats          -> one string; read all of it and apply every sentence
  .recommendedQuestions
  .primaryTables    -> [{name, reason}]; the curated core tables, in order
data.tables.<slug>
  .role             -> output | source (combined_report may say source; it is still the table to query)
  .fields           -> [{name, type, isMetric, isDimension, notes}]
  .coverage         -> rowCount, dateRange {min, max}, keyDimensions {channel: [...]}
data.compiledSql.<slug> -> {sql, compiled, truncated, compile_error}
data.modelGraph     -> outputModels, sourceModels, dependencies
data.pacing         -> monthlyBudgets, byChannelActive, currency
data.platforms      -> live API connectors for this dataset (see get_guide("platform_requests"))
```

## Step 3: what matters

| Table | Use for |
|---|---|
| `combined_report_ff` | Paid media plus CRM funnel (MQL, SAL, SQL, Customer). Default for funnel questions. |
| `combined_report` | Paid media only: spend, clicks, impressions, conversions. |
| `pacing_report` | Daily spend against monthly budget targets. |
| `pacing_report__by_channel` | Pacing by channel. |

Field rules:
- Spend is `_cost` in `combined_report` and `combined_report_ff`, and `cost` (no underscore) in `pacing_report`.
- `combined_report_ff` renames channels: Facebook -> Meta, Microsoft -> Bing, Twitter -> X.
- Funnel columns exist only in `combined_report_ff`.
- `rowCount` 0 means no data: say so; don't query it.

If `keyDimensions.channel` is empty, list channels first:

```sql
SELECT DISTINCT channel FROM `<bqDataset>.combined_report` WHERE channel IS NOT NULL ORDER BY 1
```

## Step 4: compiled SQL

`compiledSql.<slug>.sql` is the rendered SQL of each output model: the channel unions, renames and joins. Read it before explaining a number or editing a model. If `compile_error` is set on the model you need, export the bundle for the raw template (get_guide("dataset_export")).

## Hand off

Carry forward: `account_id`, `dataset_id`, `bqDataset`, `displayName`, the full caveats, the field notes (`_cost` vs `cost`, channel renames) and coverage (rowCount, dateRange) of the tables you'll use. Next: get_guide("bundle_query") for numbers, get_guide("report_builder") for a report.
