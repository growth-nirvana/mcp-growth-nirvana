---
title: Rewire package models from Fivetran to Hotglue
description: Rebuild All Paid Pro and similar package models that read Fivetran raw schemas so they read Hotglue stg__ tables instead, without renaming any output column.
---

# Growth Nirvana — Fivetran → Hotglue package rewire

## Purpose

Convert downstream **package models** (All Paid Pro reports and similar end-user-facing tables) so they read from the Hotglue **staging tables** (`stg__*`) instead of Fivetran's raw vendor schemas. The package SQL stays largely intact — dimension/metric Liquid loops, conversion pivots, joins, regexp filters, external_project mirroring — only the upstream references and a small set of Fivetran-isms get rewired.

This guide is a sibling of get_guide("scd_to_merge"). The get_guide("scd_to_merge") rebuilds the *upstream* history transformations; this guide rebuilds the *downstream* package consumers. You often need the SCD→MERGE pass done first so the package has `stg__*_history` tables to read from.

## When to use this guide

Trigger when:

- The user asks to rebuild a package model for Hotglue.
- The user drops a file into `tmp/sql/<vendor>/all_paid_pro/` (or similar staging area) that references Fivetran-style upstream tables (no `stg__` prefix).
- A SQL file contains `_fivetran_synced` or `_fivetran_*` columns.
- A SQL file does SCD-style dedup over a `<schema>.<entity>_history` table using `rank() over (partition by id order by updated_at desc)`.

## Folder convention

| Path | Contents |
|---|---|
| `tmp/sql/<vendor>/transformations/` | Hotglue transformation set — outputs `stg__*` tables. Includes `.sql` (originals) and `.merged.sql` (SCD→MERGE conversions). |
| `tmp/sql/<vendor>/all_paid_pro/` | Package models that were originally Fivetran-centric. The Hotglue rewired version is written here as `<name>.hotglue.sql` (sibling of the original). |

**Output naming:** `<original>.hotglue.sql`. **Don't** reuse `.merged.sql` for this work — that suffix means SCD→MERGE conversion, which is a different operation.

## The mechanical rewires

These run on essentially every file. Apply them all unless the file is structured differently.

### 1. Upstream table references

Add `stg__` prefix to every Fivetran upstream:

```diff
- from {{source_dataset_id}}.account_history
+ from {{source_dataset_id}}.stg__account_history

- from {{source_dataset_id}}.ad_report
+ from {{source_dataset_id}}.stg__ad_report
```

Applies to both history-style upstreams (`account_history`, `ad_history`, `ad_group_history`, `campaign_history`) and report-style upstreams (`ad_report`, `campaign_report`, `*_custom_conversions`, etc.).

### 2. Sync timestamp column

Fivetran writes `_fivetran_synced`; Hotglue writes `_gn_synced`. Used in `sync_info` CTEs and anywhere "last refresh time" is needed.

```diff
- max(datetime(_fivetran_synced, "{{ vars.timezone }}")) as max_synced_at
+ max(datetime(_gn_synced, "{{ vars.timezone }}")) as max_synced_at
```

### 3. `source_table_id` variable assignment

When the file has `{% assign source_table_id = '<name>' %}` near the top, add the `stg__` prefix:

```diff
- {% assign source_table_id = 'ad_report' %}
+ {% assign source_table_id = 'stg__ad_report' %}
```

### 4. Column-name mismatch — wrap, don't rename

**Hard rule from the user: don't rename any column references in the package body. Looker Studio dashboards bind to column names and will break.** When a Hotglue `stg__*` column doesn't match what the package references (e.g., `stg__ad_report` exposes `ad_final_urls` but the Fivetran package reads `final_urls`), add a thin wrapper CTE near the top that aliases the Hotglue column back to the Fivetran name:

```sql
report_source as (
    select
        *,
        ad_final_urls as final_urls
    from {{source_dataset_id}}.stg__ad_report
)
```

Then replace `from {{source_dataset_id}}.{{source_table_id}}` (or `from {{source_dataset_id}}.<table>`) with `from report_source` in the body. Preserves the original column references in the rest of the SQL — the body stays byte-identical.

Use a separate wrapper CTE per upstream that needs aliasing (don't combine). Name them `<upstream>_source` so the intent is clear.

**Variant — type-cast shadowing.** When the column name matches but the type differs and would break a downstream join (e.g., `stg__city_report.country_criterion_id` is STRING but the join target `geotargets.criteria_id` is INT64 — BigQuery won't auto-cast in `=`), shadow the column with the same name using `* except`:

```sql
city_report_source as (
    select
        * except(country_criterion_id),
        safe_cast(country_criterion_id as int64) as country_criterion_id
    from {{source_dataset_id}}.stg__city_report
)
```

Output column name unchanged → Looker safe. Use `safe_cast` so bad data doesn't error the whole query. Same trick works for any same-name/different-type situation.

**Variant — inline JSON extraction.** When the Hotglue column is a nested JSON blob (e.g., `stg__search_query_report.keyword_info` is `{"matchType": "PHRASE", "text": "LASIK"}` instead of flat `info_match_type` / `info_text` columns), extract inline at the source-side of an existing rename:

```diff
- , info_match_type AS keyword_match_type
- , info_text AS keyword_text
+ , JSON_VALUE(keyword_info, "$.matchType") AS keyword_match_type
+ , JSON_VALUE(keyword_info, "$.text") AS keyword_text
```

The output names (`keyword_match_type`, `keyword_text`) stay identical — those are what flow downstream to the `api` CTE and out to Looker. Don't introduce a wrapper CTE for JSON extraction; inline is cleaner and the user has confirmed this pattern. **Always add a comment** with the JSON shape so the next reader can verify the paths (e.g., note that the keys are camelCase like `matchType`, not snake_case).

Confirm the JSON shape with the user before guessing — `$.matchType` vs `$.match_type` is a silent NULL trap if you get it wrong.

### 5. Missing upstream — NULL-stub the CTE chain

When a required upstream transformation doesn't exist in `transformations/` and the user picks Option B (stub it) rather than authoring the transformation first, replace the entire chain that depends on it with a single zero-row CTE that carries the same schema. Example (Google Ads — responsive_search_ad_history not yet available):

```sql
-- responsive_search_ad_history isn't yet available as a Hotglue transformation,
-- so latest/headlines/descriptions/headlines_added/descriptions_added are stubbed
-- and final_cte returns zero rows. path_1 / path_2 / description / headline come
-- through as NULL via the LEFT JOIN below.
final_cte as (
    select
        cast(null as int64) as ad_id,
        cast(null as int64) as ad_group_id,
        cast(null as string) as path_1,
        cast(null as string) as path_2,
        cast(null as string) as description,
        cast(null as string) as headline
    where false
)
```

`where false` guarantees zero rows; the LEFT JOIN downstream picks up NULLs for every column. Keep the consuming SELECT (`api` CTE) unchanged — `final_cte.path_1`, `final_cte.headline`, etc. resolve to NULL via the join, which gracefully degrades downstream computations like `(select string_agg(part, "/") from unnest([final_url, lower(path_1), lower(path_2)]) part)` (returns just `final_url` when `path_1` / `path_2` are NULL).

Always add a comment explaining what was stubbed and why, so a future engineer knows where to plug back in once the upstream lands.

### 6. SCD-dedup CTEs collapse to `SELECT *`

Package models typically dedupe history-table CTEs to grab the latest SCD II row:

```sql
accounts as (
    select * from {{source_dataset_id}}.account_history
    qualify rank() over(partition by id order by updated_at desc) = 1
    and row_number() over(partition by id, updated_at) = 1
)
```

After Hotglue, the `stg__*_history` tables are **already one row per natural key** (the MERGE upstream guarantees that) and **`updated_at` no longer exists** (it was dropped in the SCD→MERGE conversion). The CTE collapses to:

```sql
accounts as (
    select * from {{source_dataset_id}}.stg__account_history
)
```

**Keep the CTE name intact** so the downstream joins are byte-identical. The dedup is gone, but the join shape doesn't change.

## What to verify before drafting

Before writing the `.hotglue.sql`, do these checks:

1. **Every upstream has a `stg__*` equivalent.** Grep the `transformations/` folder:

   ```bash
   cd tmp/sql/<vendor>/transformations && \
     for f in *.sql; do
       tbl=$(grep -E "^\{% assign target_table_id" "$f" | head -1 | sed -E "s/.*= '([^']+)'.*/\1/")
       echo "$f → $tbl"
     done | sort
   ```

   If a required upstream is missing, **stop and flag**. You may need to run get_guide("scd_to_merge") on a history file first, or the user hasn't dropped a required report transformation yet.

   **Default when the primary upstream `stg__*` doesn't exist: SKIP the file.** Don't write a `.hotglue.sql`. Don't stub the entire body. The user has confirmed this default — if there's no `stg__*` equivalent for the report's main source table (e.g. `stg__metro_report` doesn't exist), the file stays Fivetran-only until the upstream lands. In the reply, name the file you skipped and the missing upstream so the user has a record of what's deferred. Don't propose alternatives (deriving from a sibling, etc.) unless the user asks.

2. **Column-level compatibility.** Read the `CREATE TABLE` block of each upstream `stg__*` file. Verify:
   - Every column the package model SELECTs from that upstream exists.
   - Cost columns: Hotglue typically preserves `cost_micros INT64` (so `cost_micros / 1000000` math stays as-is). Verify per-vendor.
   - Sync column: `_gn_synced TIMESTAMP` should be present on every `stg__*`. If absent on a report table, ask the user before substituting something else.
   - For history tables, columns that were NULL-cast as placeholders in the SCD→MERGE conversion (because the Hotglue source doesn't surface them) will still be NULL in `stg__*_history`. If the package model depends on those, flag — you may need to NULL-fill in the rewrite or update the upstream merge.

3. **Other `_fivetran_*` columns.** Grep for `_fivetran_` in the package SQL. The common one is `_fivetran_synced`, but `_fivetran_deleted`, `_fivetran_id`, `_fivetran_active` may appear. There's no direct Hotglue equivalent — ask the user what to do (most likely: drop the filter, since Hotglue's merge already handles current-state).

## What does NOT change

To avoid scope creep, leave these alone:

- Dimension/metric Liquid loops (`{% for dimension in dimensions %}`).
- Conversion pivot blocks (PIVOT, conversion_action_name FOR-clause).
- `cost_micros / 1000000` math (Hotglue preserves micros).
- Account-filter clauses (`where account_id in (...)`).
- Regexp filters block.
- External project mirror block (the bottom `{%- if external_project_active -%}` section).
- Comments — preserve them as-is unless they specifically reference Fivetran behavior, in which case update or remove.
- Join keys and structure. Only the *table* changes, not the *join column names*.

## Process

1. **Read the Fivetran-centric source file** (in `tmp/sql/<vendor>/all_paid_pro/`).
2. **Grep `transformations/` for the upstream target tables** to confirm `stg__*` equivalents exist. If any are missing, stop and surface the gap.
3. **Peek at the upstream `CREATE TABLE` blocks** for column-level compatibility (cost column, sync column, column-name parity).
4. **Apply the four mechanical rewires** (table refs, sync column, source_table_id var, dedup CTE collapse).
5. **Write to `<original>.hotglue.sql`** in the same folder.
6. **In the reply**, list the rewires applied + anything notable (missing columns, dedup collapse, Fivetran-isms removed). Keep it tight.
7. **Don't dry-run** these unless the user asks. Package models depend on upstream `stg__*` tables that may not yet exist in the target dataset. Defer dry-run validation to the user.

## Common mistakes to avoid

- **Don't add `stg__` to non-Hotglue references.** Vars like `{{vars.output_dataset_id}}.{{table_id}}` (the package's own output table) stay unprefixed — that's the package's own destination, not an upstream.
- **Don't drop the CTE names** when collapsing dedup. `accounts as (select * from stg__account_history)` keeps `accounts` as the alias used by joins below.
- **Don't try to fix Fivetran-specific dedup with Hotglue equivalents.** If a CTE was doing SCD dedup, just drop it — Hotglue staging is already deduped. Adding `qualify` over `_gn_synced` would be unnecessary work and could miss edge cases.
- **Never rename columns** referenced anywhere in the package body. The user has confirmed Looker Studio dashboards bind to column names — renames break dashboards. When `stg__*` exposes a column under a different name than the Fivetran original (e.g., `ad_final_urls` vs `final_urls`), use a **wrapper CTE** (rule #4 above) to alias the Hotglue column back to the Fivetran name. Don't rewrite references in the body.
- **Don't bundle SCD→MERGE work into this pass** even if you notice an unmerged history file. Surface the gap and let the user route it to get_guide("scd_to_merge"). Keep the two passes separate so diffs stay reviewable.
- **Don't preemptively convert other files** in the package. Do one file per request unless the user explicitly asks for a batch. The user is reviewing each diff.

## Worked example

First conversion done with this guide (2026-05-28):

- Input: `tmp/sql/google_ads/all_paid_pro/google__ad_report__with_pmax.sql` — references `<schema>.account_history`, `ad_history`, `ad_group_history`, `campaign_history`, `ad_report`, `ad_performance_report_conversion_stats`, `campaign_report`, `campaign_report_custom_conversions`, plus `_fivetran_synced` in `sync_info`.
- Output: `tmp/sql/google_ads/all_paid_pro/google__ad_report__with_pmax.hotglue.sql`.
- Rewires applied: all 8 upstream tables prefixed with `stg__`, `_fivetran_synced` → `_gn_synced`, `source_table_id` `'ad_report'` → `'stg__ad_report'`, 4 SCD-dedup CTEs collapsed to `select *`, CTE names preserved.
- Untouched: cost_micros math, dimension/metric loops, conversion PIVOT, account filter, regexp filters, external_project mirror.
- All column references verified against the corresponding `stg__*` `CREATE TABLE` blocks — no NULL-placeholder gaps surfaced for this report.

## Per-vendor notes

Add notes here as new vendors are rewired. Pattern: vendor → quirks, special columns, Hotglue source tap.

| Vendor | Hotglue source stream(s) | Cost column | Sync column | Quirks |
|---|---|---|---|---|
| Google Ads | `stream_account`, `stream_ad`, `stream_adgroups`, `stream_campaign`, `stream_ad_report`, `stream_*_report`, `stream_*_custom_conversions` | `cost_micros` (preserved) | `_gn_synced` | History tables use compound key in some cases (e.g. `ad_history` on `(id, ad_group_id)`). `stg__ad_report` prefixes ad-level columns with `ad_` (Fivetran's `final_urls` → Hotglue's `ad_final_urls`, `display_url` → `ad_display_url`, etc.) — wrap with `report_source as (select *, ad_final_urls as final_urls from stg__ad_report)`. **`stg__search_query_report.keyword_info`** is JSON `{"matchType": "PHRASE", "text": "LASIK"}` (camelCase keys) instead of flat `info_match_type` / `info_text` — extract inline with `JSON_VALUE(keyword_info, "$.matchType")` / `JSON_VALUE(keyword_info, "$.text")`. **Note:** `stg__keyword_report` (different table) exposes `keyword_text` / `keyword_match_type` as flat columns — don't assume the JSON shape carries across; check each upstream's schema. **Demographic reports** (`stg__age_report`, likely also `gender`/`device`/`region`/etc.) shorten Fivetran's `ad_group_criterion_criterion_id` to just `criterion_id` — wrap both the report and `_custom_conversions` upstreams with `select *, criterion_id as ad_group_criterion_criterion_id from <table>` so the body's join/group-by references stay byte-identical. **Geotargets reference table** — Fivetran packages often hardcode `gn-shared-services-production.adwords_reference.geotargets` with column `criteria_id` (INT64). Hotglue has a per-tenant equivalent at `{{source_dataset_id}}.stg__geo_target_constant` with column `id` (STRING). Wrap as `geo_targets as (select *, safe_cast(id as int64) as criteria_id from stg__geo_target_constant)` and change body JOINs from `{{ geotargets_table_id }}` to `geo_targets`. Pair this with INT64-cast wrappers on the report tables for columns like `country_criterion_id` (STRING in Hotglue, INT64 in Fivetran) so INT64=INT64 join semantics are preserved. **`responsive_search_ad_history` is not yet a Hotglue transformation** — packages that need it (e.g. `google__ad_report`) currently NULL-stub `final_cte`. **No `stg__label` transformation yet**, and `stg__campaign_report` doesn't surface a `labels` column — packages that gate label dimensions (e.g. `google__campaign_report`) NULL-stub the `labels` CTE inside the existing `{%- if labels_active -%}` Liquid gate. |
| Meta / Facebook | TBD | TBD | TBD | TBD |
| LinkedIn Ads | TBD | TBD | TBD | TBD |
| Microsoft Ads (Bing) | TBD | TBD | TBD | TBD |
| TikTok | TBD | TBD | TBD | TBD |
| GA4 | TBD | TBD | TBD | TBD |
