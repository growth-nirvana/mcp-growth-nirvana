---
title: Export a dataset bundle
description: Download a dataset's bundle zip (raw SQL model templates, warehouse field metadata, dataset config). Rarely needed; get_dataset_context covers most work.
---

# Export a dataset bundle

A fallback. `get_dataset_context(includeSql: true)` already gives schema, compiled SQL and field names.

## When you need a bundle

- A model's `compiledSql` has a `compile_error` (custom Liquid the server couldn't render).
- You are editing a model and need its raw Liquid template.
- You need `client_dataset_config` in full (or call `get_dataset_client_config`).

Not for queries, field checks, compiled SQL or reports.

## Steps

1. `create_dataset_bundle_export(account_id, dataset_id)` -> `id` (the `bundle_export_id`).
2. Poll `get_dataset_bundle_export(account_id, dataset_id, bundle_export_id)` until `terminal: true`. On success keep `downloadUrl`, `fileName`, `checksumSha256`.
3. The `downloadUrl` is signed and expires in about 15 minutes. Download it right away and check the checksum:

```bash
curl -L "<downloadUrl>" -o "<fileName>"
echo "<checksumSha256>  <fileName>" | shasum -a 256 -c
unzip "<fileName>" -d bundle/
```

If your sandbox can't reach storage.googleapis.com, give the user the link to download themselves.

## What's inside

```
manifest.json
dag/dag.json                         model dependency graph
dataset/dataset.json, client_dataset_config.json
models/<slug>/query.sql              raw Liquid or plain SQL
models/<slug>/model.json, data_transformation.json
warehouse/tables/<table>/fields/<field>.json
```

## Report back

The dataset name and id, the bundle_export_id, its status, where you unzipped it, the number of `query.sql` files, and whether the checksum matched. An expired link: call `get_dataset_bundle_export` again or start a new export. A checksum mismatch: download again; if it still fails, start a new export.
