// Client tools for a dataset's package (such as All Paid Pro): see it, plan and change its version,
// roll it back, uninstall it and restore it. Spec tools, registered by server.js
// (registerSpecTools); the shape is described in connection-tools.js. Routes:
// /accounts/:account_id/datasets/:dataset_id/package (growth-nirvana-ui#3876).
import { z } from "zod";
import {
  destructiveAnnotations,
  readAnnotations,
  writeIdempotentAnnotations,
} from "./tool-common.js";

export const numericId = (what) =>
  z.union([z.string().regex(/^\d+$/, `${what} must be a number`), z.number().int().positive()]);
const datasetId = numericId("dataset_id").describe("The dataset (from list_datasets).");
const configuration = z
  .string()
  .optional()
  .describe("The resolved configuration YAML, when the upgrade plan shows conflicts.");

function packagePath(accountId, args, suffix = "") {
  return `/accounts/${accountId}/datasets/${String(args.dataset_id)}/package${suffix}`;
}

export const PACKAGE_TOOLS = [
  {
    name: "get_dataset_package",
    title: "Get dataset package",
    description:
      "A dataset's package: its version and status (installed, uninstalled and restorable until purgeAt, purged, none), the versions it can move to, the version a rollback goes back to, and its version history. Scope: read:datasets.",
    annotations: readAnnotations,
    input: { dataset_id: datasetId },
    request: (args, accountId) => ({ method: "GET", path: packagePath(accountId, args) }),
  },
  {
    name: "get_dataset_package_upgrade_plan",
    title: "Get package upgrade plan",
    description:
      "What moving a dataset to package_version_id (or, with rollback true, back to the version before) would do, changing nothing: the configuration merge (changes, conflicts, merged YAML) and the package models added, replaced (edited_in_dataset: edits the change overwrites) or left. Scope: read:datasets.",
    annotations: readAnnotations,
    input: {
      dataset_id: datasetId,
      package_version_id: numericId("package_version_id").optional(),
      rollback: z.boolean().optional(),
    },
    request: (args, accountId) => ({
      method: "GET",
      path: packagePath(accountId, args, "/upgrade_plan"),
      params: {
        packageVersionId: args.package_version_id === undefined ? undefined : String(args.package_version_id),
        rollback: args.rollback ? "true" : undefined,
      },
    }),
  },
  {
    name: "change_dataset_package_version",
    title: "Change package version",
    description:
      "Move a dataset to another version of its package (upgrade or downgrade). It replaces the package models, overwriting edits made to them in the dataset. Use get_dataset_package_upgrade_plan first and show the user its conflicts and edited models. config_conflicts: resolve them and send the merged YAML as configuration. Scope: run:packages.",
    annotations: destructiveAnnotations,
    input: { dataset_id: datasetId, package_version_id: numericId("package_version_id"), configuration },
    request: (args, accountId) => ({
      method: "POST",
      path: packagePath(accountId, args, "/version"),
      body: { packageVersionId: Number(args.package_version_id), configuration: args.configuration },
    }),
  },
  {
    name: "rollback_dataset_package_version",
    title: "Roll back package version",
    description:
      "Put a dataset back on the package version it was on before, the same way as a version change (overwrites edits to package models). Use get_dataset_package_upgrade_plan with rollback true first. config_conflicts: resend with the resolved configuration. Scope: run:packages.",
    annotations: destructiveAnnotations,
    input: { dataset_id: datasetId, configuration },
    request: (args, accountId) => ({
      method: "POST",
      path: packagePath(accountId, args, "/rollback"),
      body: { configuration: args.configuration },
    }),
  },
  {
    name: "uninstall_dataset_package",
    title: "Uninstall dataset package",
    description:
      "Uninstall a dataset's package: its package models stop building; the dataset's own models stay. Their BigQuery tables are kept for 30 days, and restore_dataset_package undoes it until then. Scope: run:packages.",
    annotations: destructiveAnnotations,
    input: { dataset_id: datasetId },
    request: (args, accountId) => ({ method: "DELETE", path: packagePath(accountId, args) }),
  },
  {
    name: "restore_dataset_package",
    title: "Restore dataset package",
    description:
      "Undo a package uninstall within 30 days: the package models come back as they were and build on the dataset's next run. Scope: run:packages.",
    annotations: writeIdempotentAnnotations,
    input: { dataset_id: datasetId },
    request: (args, accountId) => ({ method: "POST", path: packagePath(accountId, args, "/restore"), body: {} }),
  },
];
