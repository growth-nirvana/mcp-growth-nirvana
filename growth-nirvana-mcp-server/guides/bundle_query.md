---
title: Answer questions with SQL
description: Spend, CPA, CTR, CPC, conversions, channel and campaign performance, trends and pacing from a dataset, with query templates and fixes for common errors.
---

# Answer questions with SQL

Needs `bqDataset`, caveats and field names from get_guide("discover"). Never guess the BigQuery dataset name: always use `meta.bqDataset` from `get_dataset_context`.

## 1. Pick the table

| Question | Table | Spend column |
|---|---|---|
| Spend, clicks, impressions, conversions, CPA, CTR, CPC | `combined_report` | `_cost` |
| Funnel (MQL, SAL, SQL, Customer) with paid media | `combined_report_ff` | `_cost` |
| Budget pacing against monthly targets | `pacing_report` | `cost` |
| Keyword, creative or other detail | the model named in `primaryTables` or `tables` | check `fields` |

Say which table you chose and why. Check `coverage.rowCount > 0` first.

## 2. Check the fields

Use `data.tables.<slug>.fields`. Remember the `_cost` / `cost` split, the `_ff` channel renames (Facebook -> Meta, Microsoft -> Bing, Twitter -> X) and that funnel columns live only in `combined_report_ff`. Apply every caveat.

## 3. Run it

```
create_query_execution(account_id, query: "<SQL>")                     -> query_execution_id
get_query_execution(account_id, query_execution_id, includeResults: true, row_limit: 200)
```

Poll `get_query_execution` until `run_state` is `done`. On `errored`, read `error_message`, fix the SQL and run it again. Reference tables as `` `<bqDataset>.<table>` ``. Use `SAFE_DIVIDE` and `NULLIF(x, 0)` for every ratio, and `'YYYY-MM-DD'` dates. One SELECT per call: GN dry-runs the SQL and refuses anything else (`not_a_select`). Changing tables (INSERT, UPDATE, DELETE, MERGE, CREATE, DROP) is `create_statement_execution`, only when the user asks for it; never run transformation SQL here.

## Templates

Channel scorecard:

```sql
SELECT
  channel,
  ROUND(SUM(_cost), 2) AS spend,
  SUM(_impressions) AS impressions,
  SUM(_clicks) AS clicks,
  SUM(_conversions) AS conversions,
  ROUND(SAFE_DIVIDE(SUM(_clicks), NULLIF(SUM(_impressions), 0)), 4) AS ctr,
  ROUND(SAFE_DIVIDE(SUM(_cost), NULLIF(SUM(_clicks), 0)), 2) AS cpc,
  ROUND(SAFE_DIVIDE(SUM(_cost), NULLIF(SUM(_conversions), 0)), 2) AS cpa
FROM `<bqDataset>.combined_report`
WHERE date BETWEEN '<start>' AND '<end>'
GROUP BY 1 ORDER BY 2 DESC
```

Full funnel by channel:

```sql
SELECT
  channel,
  ROUND(SUM(_cost), 2) AS spend,
  SUM(MQL) AS mql, SUM(SAL) AS sal, SUM(SQL) AS sql_opps, SUM(Customer) AS customers,
  ROUND(SAFE_DIVIDE(SUM(_cost), NULLIF(SUM(MQL), 0)), 2) AS cpl,
  ROUND(SAFE_DIVIDE(SUM(_cost), NULLIF(SUM(Customer), 0)), 2) AS cac
FROM `<bqDataset>.combined_report_ff`
WHERE date BETWEEN '<start>' AND '<end>' AND channel IS NOT NULL
GROUP BY 1 ORDER BY 2 DESC
```

Top campaigns:

```sql
SELECT channel, campaign_name,
  ROUND(SUM(_cost), 2) AS spend,
  SUM(_conversions) AS conversions,
  ROUND(SAFE_DIVIDE(SUM(_cost), NULLIF(SUM(_conversions), 0)), 2) AS cpa
FROM `<bqDataset>.combined_report`
WHERE date BETWEEN '<start>' AND '<end>' AND campaign_name IS NOT NULL
GROUP BY 1, 2 ORDER BY 3 DESC
LIMIT 25
```

Daily trend by channel:

```sql
SELECT date, channel, ROUND(SUM(_cost), 2) AS spend
FROM `<bqDataset>.combined_report`
WHERE date BETWEEN '<start>' AND '<end>'
GROUP BY 1, 2 ORDER BY 1, 2
```

Week over week:

```sql
WITH this_week AS (
  SELECT channel, ROUND(SUM(_cost), 2) AS spend, SUM(_conversions) AS conversions
  FROM `<bqDataset>.combined_report` WHERE date BETWEEN '<start>' AND '<end>' GROUP BY 1
), last_week AS (
  SELECT channel, ROUND(SUM(_cost), 2) AS spend, SUM(_conversions) AS conversions
  FROM `<bqDataset>.combined_report` WHERE date BETWEEN '<prior_start>' AND '<prior_end>' GROUP BY 1
)
SELECT COALESCE(t.channel, l.channel) AS channel,
  t.spend AS this_week_spend, l.spend AS last_week_spend,
  ROUND(SAFE_DIVIDE(t.spend - l.spend, NULLIF(l.spend, 0)), 4) AS spend_change,
  t.conversions AS this_week_conv, l.conversions AS last_week_conv
FROM this_week t FULL OUTER JOIN last_week l USING (channel)
ORDER BY 2 DESC
```

Month-to-date pacing:

```sql
SELECT date, cost AS daily_spend, running_cost AS mtd_spend, target AS monthly_budget,
  daily_target, avg_cost_5d,
  ROUND(SAFE_DIVIDE(running_cost, NULLIF(target, 0)), 4) AS pacing_rate
FROM `<bqDataset>.pacing_report`
WHERE DATE_TRUNC(date, MONTH) = DATE_TRUNC(CURRENT_DATE(), MONTH)
ORDER BY date
```

Coverage and freshness check:

```sql
SELECT MIN(date) AS min_date, MAX(date) AS max_date, COUNT(*) AS total_rows,
  STRING_AGG(DISTINCT channel ORDER BY channel) AS channels,
  MAX(IF(_cost > 0, date, NULL)) AS last_date_with_spend
FROM `<bqDataset>.combined_report`
```

Columns of a table when unsure:

```sql
SELECT column_name, data_type FROM `<bqDataset>.INFORMATION_SCHEMA.COLUMNS`
WHERE table_name = 'combined_report' ORDER BY ordinal_position
```

## Fixes

| Symptom | Fix |
|---|---|
| Zero rows | Run the coverage check; compare your dates with `max_date`. |
| `Unrecognized name: cost` in combined_report | Use `_cost`. |
| `Unrecognized name: _cost` in pacing_report | Use `cost`. |
| Channel filter returns nothing | Check the name; `_ff` uses Meta, Bing, X. |
| MQL/SAL/SQL not found | They exist only in `combined_report_ff`. |
| Dataset not found | Use the full `meta.bqDataset`, not the alias. |
| `truncated: true` | Raise `row_limit` (500, 1000) or aggregate more. |
| `not_a_select` | Send one SELECT (no DECLARE or scripts). To change tables, ask the user, then use `create_statement_execution`. |
| NULL CPA / CTR | Zero denominators; that's `SAFE_DIVIDE` working. Say so. |
| A platform with zero rows | The client isn't running it or it hasn't synced. Note it; it isn't an error. |

## Answering

Name the client account, dataset, table and date range with every number. When a warehouse number looks wrong, check it against the platform's own API (get_guide("platform_requests")) before blaming the model.
