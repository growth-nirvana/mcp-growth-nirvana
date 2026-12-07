---
title: Build a paid media report
description: Turn a dataset into a client-ready report (slide deck, document, live artifact or inline summary), with the standard sections, narrative formula and data footnote.
---

# Build a paid media report

For a saved, reusable or branded report, follow get_guide("report_workflow") instead; it starts the same way.

## 1. Scope

Ask only what's missing: which client (account and dataset), the date range (default: last 30 days for monthly, last 7 for weekly, ending yesterday), and the format (deck, document, live artifact or inline summary).

## 2. Context

get_guide("discover"): `get_dataset_context(account_id, datasetId, includeSql: true)`. Keep `meta.bqDataset`, `meta.timezone`, `context.caveats` (apply them all), `context.primaryTables`, each table's `coverage.rowCount`, and `pacing.monthlyBudgets`. Check `list_report_templates(account_id)` first: if a template fits, use its queries.

## 3. Queries

End dates are relative (`CURRENT_DATE() - 1`), never hard-coded. Skip a table with `rowCount` 0 and say so. See get_guide("bundle_query") for SQL.

Always:
- the channel scorecard (spend, impressions, clicks, conversions, CTR, CPC, CPA) from `combined_report`
- the top 10 campaigns by spend, with CPA

When there's data:
- the funnel by channel (MQL, SAL, SQL, Customer, CPL, CAC) from `combined_report_ff`
- month-to-date pacing from `pacing_report` (only if `pacing.monthlyBudgets` has targets)

## 4. Format

**Slide deck** (client-facing): use the connected presentation tool and pass all numbers in, since it can't query. Slides: title (client, dates, agency); executive summary (4 KPI cards and 3 sentences); spend by channel; channel scorecard; top 10 campaigns; pacing (if budgets exist); 3 observations; 3 to 5 numbered recommendations; data source.

**Document**: executive summary, KPI scorecard, channel breakdown, funnel (if present), top campaigns, observations, recommendations, data source.

**Live artifact**: one React file with Recharts. Use the account's brand kit (`get_brand_kit`) when it has tokens; otherwise these neutral colors:

```js
const COLORS = { primary: '#4f86c6', positive: '#52b788', negative: '#e63946', neutral: '#94a3b8',
  bg: '#0f172a', surface: '#1e293b', text: '#f1f5f9', muted: '#64748b' }
```

**Inline**: a markdown table and a short narrative, for quick answers only.

## 5. Narrative

Executive summary: "[Client] invested $X across N channels in [period], producing X conversions at a blended CPA of $X. [Top channel] took X% of spend at $X CPA. [Notable trend or anomaly]. [One forward-looking observation.]"

Each recommendation is numbered, names a channel, campaign or metric, says the action (scale, pause, restructure, test, investigate) and gives a one- or two-sentence reason from the data.

Creative performance: to show what an ad looked like, see get_guide("meta_creatives") (Meta) or the image steps in get_guide("platform_requests").

## 6. Footnote (always)

*Data: [displayName] · [tables] · [date range] · Generated [today] via Growth Nirvana*

## Flag clearly

- a major channel with no rows in the period (a data gap, not zero spend)
- `combined_report_ff` channel names differ from `combined_report` (Meta vs Facebook)
- a date range past `coverage.dateRange.max`
- no budget targets (`pacing.monthlyBudgets` empty)
- conversions far below prior periods (a possible tracking gap)

## Recurring reports

Two ways, by where the report should run:

- **In Growth Nirvana:** save it as a report spec (get_guide("report_workflow")) and set its `schedule`. Running a saved spec (`run_report_spec`) needs the user's explicit yes.
- **As a Claude scheduled task** (Claude runs it and delivers the deck or document): use the weekly-paid-media-report prompt, or this task text:

```
Build the [weekly/monthly] paid media report for [client] in Growth Nirvana account [account_id].
Date range: the [N] days ending yesterday. Output: [slide deck / document].
Follow get_guide("report_builder"): find the dataset, load get_dataset_context with includeSql: true,
apply every caveat, query the channel scorecard, top 10 campaigns and MTD pacing (skip pacing when
pacing.monthlyBudgets is empty and say so), build the output and end with the data footnote.
```

Run it once by hand before relying on the schedule.
