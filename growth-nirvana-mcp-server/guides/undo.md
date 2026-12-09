---
title: Undo changes: versions, revert and restore
description: Find what changed and put it back: revert a version or restore a deleted connection, transformation model, package, report spec, dataset, archived account or removed member.
---

# Undo changes: versions, revert and restore

## Rules

- **Look before you undo.** Read the versions list first and show the user which version or deleted item you'll bring back and what it changes. Revert or restore only with their explicit yes.
- A revert is itself a new version, so it can be undone the same way.
- Deleted items are kept for a while (30 days for connections, transformation models and package uninstalls), then purged for good. Say so when a restore is refused as purged.

## What to call

| Thing | See its history | Put a version back | Find deleted ones | Restore |
|---|---|---|---|---|
| Connection (Aria) | `get_connection_history` | `revert_connection(connection_id, version_id)` | by its id (`get_connection_history` works for deleted ones) | `restore_connection` (30 days) |
| Transformation model | `list_transformation_model_versions` (`include_state` for the SQL) | `revert_transformation_model(..., version_id)` (restores a deleted one first) | `list_dataset_transformation_models(deleted: true)` | `restore_transformation_model` (30 days) |
| Dataset package | `get_dataset_package` (version history) | `rollback_dataset_package_version` (plan it with `get_dataset_package_upgrade_plan(rollback: true)`) | `get_dataset_package` (status uninstalled, `purgeAt`) | `restore_dataset_package` (30 days) |
| Report spec | `list_report_spec_versions` | `revert_report_spec(report_spec_id, version_id)` | `list_report_specs(deleted: true)` | `restore_report_spec` |
| Custom dimension | `list_custom_dimension_versions` | `revert_custom_dimension(custom_dimension_id, version_id)` (the draft; publish to make it live) | `list_custom_dimensions(deleted: true)` | `restore_custom_dimension` |
| Dataset | `list_dataset_versions` | `revert_dataset(dataset_id, version_id)` (settings: name, alias, enabled, schedule, skip-unchanged, run-after) | `list_datasets(deleted: true)` | `restore_dataset` |
| Account | `list_account_versions` | `rename_account` back to the old name | `archive_account` archived it | `restore_account` (within 30 days of the archive: whoever archived it, its owners, the organization's owners and admins; Growth Nirvana support any time) |
| Member | `list_members(include_removed: true)` | `set_member_role` / `set_member_switches` back | `remove_member` removed them | `restore_member` (role and switches as they were) |
<!-- support -->
| Hotglue linked source | `list_connector_linked_source_snapshots` | `restore_connector_linked_source(snapshot_id)` | none | none |
<!-- /support -->

Only versions marked revertable can be reverted. Restoring a report spec is refused while another spec in the dataset has its name: rename that one first, with the user's yes.

## Who can

The same rights as GN's own pages: changes and restores need the manager role or above in the account (deleting a connection: admins and owners). `not_allowed` says who can; pass it on and don't retry. `insufficient_scope`: the user reconnects Growth Nirvana and ticks the permission named in the error.
