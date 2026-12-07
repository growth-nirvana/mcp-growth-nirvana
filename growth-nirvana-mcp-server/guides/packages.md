---
title: Install and manage All Paid Pro and other packages
description: Install All Paid Pro (the paid media reporting package) on a connector, follow the install, and upgrade, roll back, uninstall or restore a dataset's package.
---

# Install and manage All Paid Pro and other packages

All Paid Pro is Growth Nirvana's paid media reporting package: one dataset with `combined_report`, `combined_report_ff`, `pacing_report` and the per-platform models behind them, built from the ad platforms a connector syncs. Each dataset has at most one package, at one version.

## Rules

- **Show the plan, get a yes.** Installing, changing a version, rolling back and uninstalling all change the client's reporting: say what will happen (connector, dataset name, version) and wait for the user's explicit yes.
- Changing a version overwrites edits made to the package's models in the dataset. Show them first (the upgrade plan lists them).
- Say which client account, connector and dataset you used.

## Install All Paid Pro

1. **Is it already there?** `list_datasets(account_id)` and `search_dataset_contexts(account_id, q: "All Paid Pro")`. Installing twice makes a second dataset; reuse the first unless the user wants another.
2. **Pick the connector** whose data it reports on: `list_connectors(account_id)`. Check it has synced (get_guide("connections")): a package on an empty connector builds empty tables.
3. **Install** (with the user's yes): `install_all_paid_pro(account_id, connector_id, dataset_display_name)`.
   - `connector_id` is the connector's number. For a Hotglue connection (`hotglue_1795`) pass `"1795"` and `hotglue_dataset: true`; for a Fivetran connector pass its number.
   - `dataset_display_name` is what people see, for example "PKG - All Paid Pro - <Client>". `name_suffix` or `dataset_name` set the BigQuery name; leave them out unless the user asks.
   - `package_version_id` picks a version; leave it out for the current one.
   - Send an `idempotency_key` (any unique string) so a retried call doesn't install twice.
   - Aria connections (`aria_{id}`): this tool doesn't install on them yet; ask Growth Nirvana support.
4. **Follow it:** `get_package_install(account_id, package_install_id)` until `status` is `success` or `failed` (`pending` -> `creating_dataset` -> `installing_package`). On `failed`, pass on `error_message`.
5. **Check it:** `get_dataset_context(account_id, datasetId, includeSql: true)` on the new `dataset_id`. Tables fill on the dataset's first run; `coverage.rowCount` 0 right after the install is normal.

Scope: `run:packages`, and the manager role or above (or the `packages` switch, get_guide("team")).

## Change, roll back, uninstall, restore

- `get_dataset_package(account_id, dataset_id)`: version, status, the versions it can move to, the rollback target and the history.
- **Upgrade or downgrade:** `get_dataset_package_upgrade_plan(dataset_id, package_version_id)` first. Show the user the configuration conflicts and the package models edited in the dataset (`edited_in_dataset`: the change overwrites them). Then, with their yes, `change_dataset_package_version(dataset_id, package_version_id)`. `config_conflicts`: resolve them and resend the merged YAML as `configuration`.
- **Roll back:** `get_dataset_package_upgrade_plan(dataset_id, rollback: true)`, then `rollback_dataset_package_version(dataset_id)`.
- **Uninstall:** `uninstall_dataset_package(dataset_id)`: the package models stop building; the dataset's own models stay; tables are kept 30 days.
- **Restore:** `restore_dataset_package(dataset_id)` within those 30 days (`get_dataset_package` shows `purgeAt`).

To add a model beside the package's, or change one, see get_guide("transform_authoring").<!-- support --> Package models moving from Fivetran to Hotglue tables: get_guide("fivetran_to_hotglue").<!-- /support -->
