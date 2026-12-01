---
title: Convert SCD Type 2 models to a MERGE
description: Migrate SCD Type 2 transformations (_gn_start/_gn_active/_gn_end/_gn_id, UPDATE + INSERT in a transaction) to one BigQuery MERGE keeping one row per natural key.
---

# Growth Nirvana — SCD Type 2 → simple MERGE migration

## Purpose

Convert Growth Nirvana transformation models that implement SCD Type 2 (full history of changes via `_gn_start` / `_gn_active` / `_gn_end` columns and a content-hash `_gn_id`) into simple BigQuery `MERGE` statements that keep one row per natural key with no history. This is for cases where the consuming use case doesn't need history — just current-state.

This guide is a specialization of get_guide("transform_authoring") — defer to that one for dry-run validation and handoff conventions.

**Sibling guide:** get_guide("fivetran_to_hotglue") handles the *downstream* package rewires (All Paid Pro and similar end-user reports) that consume the `stg__*` tables this guide produces. The two often run back-to-back: SCD→MERGE on the history transformations first, then Fivetran→Hotglue on the package models that read them.

## When to use this guide

Trigger when the user:

- Asks to "simplify" or "convert" or "migrate" one or more SCD II transformations.
- Drops SQL files into `tmp/sql/**/*.sql` (or similar staging folder) and asks for the merge version.
- References specific columns from the SCD pattern (`_gn_start`, `_gn_active`, `_gn_end`, `_gn_id`).
- Says "merge on source.id = target.id" or "just keep the latest row per id."

## The SCD II signature to recognize

If the source SQL has all of these, it's the SCD II pattern this guide handles:

1. **Liquid templating header** assigning `target_dataset`, `target_table_id`, `source_dataset`, `source_table_id`, `drop_source_table`, and a `vars.models.<switchover_name>.active` gate.
2. **`INFORMATION_SCHEMA` table-exists check** before any DML.
3. **`CREATE TABLE IF NOT EXISTS`** with these SCD-specific columns: `_gn_start TIMESTAMP`, `_gn_active BOOL`, `_gn_end TIMESTAMP`, `_gn_synced TIMESTAMP`, and a content-hash `_gn_id STRING`.
4. **A temp table** holding the latest deduped batch (often via `ROW_NUMBER() OVER (PARTITION BY <natural_key> ORDER BY _time_extracted DESC)` + `WHERE rn = 1`).
5. **A `BEGIN TRANSACTION`** wrapping:
   - An `UPDATE` that closes existing active rows (`_gn_active = FALSE`, `_gn_end = CURRENT_TIMESTAMP()`) where a hash comparison detects a change.
   - An `INSERT` that adds new rows (where no active row exists for that id).
6. **Often** a placeholder `updated_at TIMESTAMP '9999-01-01'` sentinel column that nothing actually populates from source. Treat as dead schema unless told otherwise.

If the file matches this signature, the conversion is mechanical.

## The target MERGE pattern

A single `MERGE` replaces the temp-table + UPDATE + INSERT + TRANSACTION dance. MERGE is atomic on its own. The shape:

```sql
MERGE INTO `{{target_dataset}}.{{target_table_id}}` AS target
USING (
  WITH base AS (
    SELECT
      *,
      ROW_NUMBER() OVER (PARTITION BY <source_natural_key> ORDER BY _time_extracted DESC) AS rn
    FROM `{{source_dataset}}.{{source_table_id}}`
    WHERE <source_natural_key> IS NOT NULL
  )
  SELECT
    CAST(<source_natural_key> AS INT64) AS id,
    CURRENT_TIMESTAMP() AS _gn_synced,
    -- ...all the same column mappings as the original SCD II SELECT
  FROM base
  WHERE rn = 1
) AS source
ON target.id = source.id
WHEN MATCHED THEN UPDATE SET
  _gn_synced = source._gn_synced,
  <every other column> = source.<every other column>
WHEN NOT MATCHED THEN INSERT (<column list>) VALUES (source.<column list>);
```

## What to keep, what to drop

| SCD II element | Decision | Why |
|---|---|---|
| Liquid header (vars assignments) | **Keep verbatim** | Project convention; downstream tooling depends on it. |
| `switchover_<name>.active` gate | **Keep verbatim** | Feature-flag for switching the model on/off. |
| `INFORMATION_SCHEMA` table-exists check + `IF table_exists THEN` / `END IF` | **Keep verbatim** | Avoids failing when source table hasn't landed yet. |
| `CREATE TABLE IF NOT EXISTS` | **Keep, with trimmed schema** | Drop SCD-specific columns from the schema (see below). |
| `_gn_start TIMESTAMP` | **Drop** | History column; no point without history. |
| `_gn_active BOOL` | **Drop** | Always TRUE in a merge target. |
| `_gn_end TIMESTAMP` | **Drop** | History column; always NULL in a merge target. |
| `_gn_id STRING` (content hash) | **Drop** | Was for change detection during SCD updates. MERGE always overwrites on match, so the hash is dead weight. |
| `_gn_synced TIMESTAMP` | **Keep, update on every merge** | "When was this row last refreshed?" — cheap and useful downstream. Set to `CURRENT_TIMESTAMP()` in both MATCHED-UPDATE and NOT-MATCHED-INSERT branches. |
| `updated_at TIMESTAMP '9999-01-01'` sentinel | **Drop by default** | Dead schema. Confirm with user if uncertain. |
| Source-column mappings + NULL casts for placeholder fields | **Keep verbatim** | Schema continuity. Some columns are intentionally NULL-populated (Hotglue source doesn't surface them yet) — preserve so downstream consumers don't break. |
| Dedup logic (ROW_NUMBER + PARTITION BY + WHERE rn=1) | **Keep verbatim** | Still needed — source can have multiple raw rows per natural key. |
| `BEGIN TRANSACTION` / `COMMIT TRANSACTION` | **Drop** | MERGE is atomic; the transaction was only needed because UPDATE + INSERT were two statements. |
| Hash comparison logic in the UPDATE's WHERE clause | **Drop** | No longer needed — MERGE always updates on match. |
| `{% if drop_source_table %}DROP TABLE ...{% endif %}` cleanup | **Keep verbatim** | Existing cleanup convention. |

## Process

1. **Confirm the source folder.** Default: `tmp/sql/<package>/<model>.sql`. If the user doesn't specify, ask which file(s) before starting.
2. **Read each `.sql` file** and verify it matches the SCD II signature above. If it doesn't match (e.g. different SCD variant, no `_gn_*` columns, uses a different pattern), **stop and flag** — don't force-fit the conversion.
3. **Identify the natural key.** Usually obvious from the dedup PARTITION BY clause — `customer__id`, `campaign__id`, `ad_group__id`, etc. The target table uses `id` (after `CAST(<source_natural_key> AS INT64)`). **Compound keys are possible** — e.g. `ad_history` uses `PARTITION BY adGroupAd__ad__id, adGroup__id` and matches the close-out UPDATE on both columns. When you see this, mirror it: PARTITION BY both columns in the dedup CTE, filter `WHERE <both> IS NOT NULL`, and use a compound predicate in the MERGE `ON` clause (`ON target.id = source.id AND target.ad_group_id = source.ad_group_id`). BigQuery MERGE supports compound ON predicates fine.
4. **Identify any decision points** before drafting:
   - Is `updated_at = '9999-01-01'` actually dead schema, or used somewhere? Default: drop. Ask once across all files if more than one file has it.
   - Any never-populated columns the user wants dropped? Default: keep (schema continuity).
5. **Write the merged version** to a sibling file: `<original>.merged.sql` (not overwriting the original). This lets the user diff.
6. **For batch jobs** (multiple files), apply the same decisions consistently — don't re-ask per file. Summarize the per-file changes in one reply after the batch.
7. **Dry-run handoff.** Per get_guide("transform_authoring"): dry-run requires a `dataset_id`. Ask once after the batch is drafted; don't block file generation on it.

## Common mistakes to avoid

- **Don't drop `_gn_synced`.** It's the one history-adjacent column worth keeping. User has explicitly confirmed this preference.
- **Don't drop the dedup CTE** even though "MERGE handles duplicates." MERGE in BigQuery errors if multiple source rows match the same target row — you must dedupe source first.
- **Replace `QUALIFY RANK() OVER (...) = 1` with `ROW_NUMBER()`.** Some source files use `RANK()` for dedup, which returns multiple rows on ties in the ORDER BY column (`_time_extracted`). MERGE rejects that with `UPDATE/MERGE must match at most one source row for each target row`. The SCD II pattern tolerated ties (silently inserting duplicates was a latent bug); MERGE doesn't. Always use `ROW_NUMBER() OVER (PARTITION BY <key> ORDER BY _time_extracted DESC)` with `WHERE rn = 1` regardless of which one the source SQL used.
- **Don't drop the table-exists check** in the name of simplification. It guards the first-run case when source hasn't landed yet.
- **Don't replace the MERGE with a `CREATE OR REPLACE TABLE`.** That destroys historical inserts the user has accumulated. MERGE is the only safe choice for an in-place update.
- **Don't drop never-populated NULL-cast placeholder columns by default.** Some downstream consumers reference these columns even when they're NULL. Schema continuity matters. Ask before trimming.
- **Don't write a `WHEN MATCHED AND <hash differs> THEN UPDATE`** "to avoid unnecessary writes." That reintroduces the change-detection complexity the migration was meant to remove. Always update on match — it's simpler and BigQuery handles the write cost fine.

## Worked example

The first conversion done with this guide (2026-05-28): `tmp/sql/google_ads/account_history.sql` → `tmp/sql/google_ads/account_history.merged.sql`. Natural key was `customer__id`. All decision points above were applied as defaults (keep `_gn_synced`, drop `_gn_id` and `updated_at`, preserve NULL-cast placeholder columns).
