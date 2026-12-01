---
title: Save, brand and publish a report
description: Two phases. Iterate on a scratch-pad report until the user approves, then save a report spec (and optionally a template), apply the brand kit and publish. Also how to run a saved report.
---

# Save, brand and publish a report

```
Phase 1  SCRATCH PAD  build and iterate until the user approves ("looks good, save it")
Phase 2  PUBLISH      save the spec (and template) -> brand kit -> final report -> optional schedule
```

Never start Phase 2 without the user's explicit approval of the scratch pad.

## Phase 1: scratch pad

1. **Templates first.** `list_report_templates(account_id)`. If any exist, list them and ask: use one, or start from scratch? A chosen template's `queries[].sql` runs as written, with its tokens filled in.
2. **Context.** `search_dataset_contexts` -> `get_dataset_context(account_id, datasetId, includeSql: true)`. Keep `bqDataset`, `timezone`, caveats, primaryTables.
3. **Queries** (check `rowCount > 0`, end date `CURRENT_DATE() - 1`, default last 30 days):

| Slug | Table | When |
|---|---|---|
| `channel_scorecard` | `combined_report` | always |
| `top_campaigns` | `combined_report` | always |
| `full_funnel` | `combined_report_ff` | has rows and MQL/SAL fields |
| `pacing` | `pacing_report` | `pacing.monthlyBudgets` not empty |

4. **Render** one React + Recharts artifact in neutral colors (no brand yet): KPI cards (spend, conversions, blended CPA, top channel), spend by channel bars, the scorecard table, top 10 campaigns, the funnel and pacing when present, and a footer: client · tables · dates · "via Growth Nirvana".
5. **Iterate** on every change straight away (new window, add or drop a section, break out a channel, fix a metric) and re-render.
6. **Approval** sounds like "save it", "looks good", "publish it", "make this a template". Then Phase 2.

## Phase 2: publish

1. **Name it.** Suggest "[Client] [N]-Day Performance Report". Ask whether to also save a reusable template for other clients.
2. **Save** (needs `write:report_templates` / `write:report_specs`, and the user's yes):
   - Template (optional): `create_report_template(account_id, name, queries, sections, defaultDateWindow: {type: "rolling", days: 30})`. Generic name, never a client's. Store SQL exactly, with tokens: `{{bq_dataset}}`, `{{date_start}}`, `{{date_end}}`.
   - Spec (always): `create_report_spec(account_id, dataset_id, templateId?, name)`. Client-specific name; only fields that differ from the template go in `overrides`. Keep the spec id.
3. **Brand.** `get_brand_kit(account_id)`. If it has no tokens, ask for the client's website, read its colors, fonts and logo yourself (fetch the site), show them to the user to confirm, then `update_brand_kit(account_id, brandKit: {source: "url", sourceRef, tokens})`. Tokens are values only (colors, fonts, logo URL): the brand kit refuses component code, HTML or scripts. Build the charts from the tokens each time.
4. **Format.** Ask: slide deck (`presentation`), document (`document`) or live artifact (`artifact`). Pass all numbers to the presentation tool. Every format ends with *[displayName] · [tables] · [date range] · Generated [today] via Growth Nirvana*.
5. **Schedule** (offer once): `update_report_spec(account_id, report_spec_id, schedule: {frequency: "weekly", cron: "0 7 * * 1", output_format: "presentation"})`. `output_format` is always `presentation`, `document` or `artifact`, never a tool name.

## Running a saved report

`search_dataset_contexts` -> `list_report_specs(account_id, dataset_id)` -> the user picks one -> `get_report_spec(account_id, report_spec_id, resolved: true)` -> `get_dataset_context(includeSql: true)` to refresh caveats. Fill tokens (`{{date_start}}` = today minus the window, `{{date_end}}` = yesterday), run each of the spec's queries, and render in the spec's `output_format` (ask if unset) with the brand kit. `run_report_spec` (a server-side run) needs the user's explicit yes; follow it with `get_report_run`, and `list_published_reports` for the output.

## Rules

- Never hard-code dates; use `CURRENT_DATE()` or tokens.
- Never skip the scratch pad.
- Never ask the user to upload files for branding; read the website.
- Confirm brand colors with the user before saving them.
- Templates are generic; specs are per client.
- Save SQL exactly as written, with tokens.
- Every create, update or run needs the user's explicit yes.
