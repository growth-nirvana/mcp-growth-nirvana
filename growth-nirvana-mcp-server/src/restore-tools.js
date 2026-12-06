// Undo tools for report specs, datasets and accounts: versions, revert, delete and restore. Spec
// tools, registered by server.js (registerSpecTools); the shape is described in
// connection-tools.js. Routes from growth-nirvana-ui#3879. Deleted report specs and datasets are
// listed by list_report_specs / list_datasets with deleted: true.
import { z } from "zod";
import {
  destructiveAnnotations,
  readAnnotations,
  writeIdempotentAnnotations,
} from "./tool-common.js";
import { numericId } from "./package-tools.js";

const reportSpecId = z
  .union([z.string().regex(/^[A-Za-z0-9_-]+$/, "a report spec id such as rspec_12"), z.number().int().positive()])
  .describe("The report spec (from list_report_specs).");
const datasetId = numericId("dataset_id").describe("The dataset (from list_datasets).");
const versionId = numericId("version_id").describe("A revertable version's id from the versions list.");
const accountId = z
  .union([z.string().regex(/^\d+$/, "a numeric account id"), z.number().int().positive()])
  .describe("The Growth Nirvana account id (from list_my_accounts).");
const paging = {
  page: z.number().int().positive().optional(),
  per_page: z.number().int().positive().max(100).optional(),
};

const specPath = (aid, args, suffix = "") => `/accounts/${aid}/report_specs/${String(args.report_spec_id)}${suffix}`;
const datasetPath = (aid, args, suffix = "") => `/accounts/${aid}/datasets/${String(args.dataset_id)}${suffix}`;

export const RESTORE_TOOLS = [
  {
    name: "list_report_spec_versions",
    title: "List report spec versions",
    description:
      "A report spec's history, newest first (deleted specs too): each change with who made it, old and new values, and whether revert_report_spec can put it back. Scope: read:report_specs.",
    annotations: readAnnotations,
    input: { report_spec_id: reportSpecId, ...paging },
    request: (args, aid) => ({ method: "GET", path: specPath(aid, args, "/versions"), params: { page: args.page, per_page: args.per_page } }),
  },
  {
    name: "revert_report_spec",
    title: "Revert a report spec",
    description:
      "Put a report spec's name, dataset, template and overrides back the way they were right after a version (from list_report_spec_versions). The revert is a new version. Scope: write:report_specs.",
    annotations: writeIdempotentAnnotations,
    input: { report_spec_id: reportSpecId, version_id: versionId },
    request: (args, aid) => ({ method: "POST", path: specPath(aid, args, "/revert"), body: { versionId: Number(args.version_id) } }),
  },
  {
    name: "delete_report_spec",
    title: "Delete a report spec",
    description:
      "Delete a report spec: it is no longer listed or run, its published reports are hidden and its open runs are cancelled. Its history, runs and published reports are kept, and restore_report_spec brings it back. Scope: write:report_specs.",
    annotations: destructiveAnnotations,
    input: { report_spec_id: reportSpecId },
    request: (args, aid) => ({ method: "DELETE", path: specPath(aid, args) }),
  },
  {
    name: "restore_report_spec",
    title: "Restore a report spec",
    description:
      "Restore a deleted report spec: listed, runnable and its published reports shown again. Refused while another spec in the dataset has its name. Scope: write:report_specs.",
    annotations: writeIdempotentAnnotations,
    input: { report_spec_id: reportSpecId },
    request: (args, aid) => ({ method: "POST", path: specPath(aid, args, "/restore"), body: {} }),
  },
  {
    name: "list_dataset_versions",
    title: "List dataset versions",
    description:
      "A dataset's history, newest first (deleted datasets too): each change with who made it, old and new values, and whether revert_dataset can put it back. Scope: read:datasets.",
    annotations: readAnnotations,
    input: { dataset_id: datasetId, ...paging },
    request: (args, aid) => ({ method: "GET", path: datasetPath(aid, args, "/versions"), params: { page: args.page, per_page: args.per_page } }),
  },
  {
    name: "revert_dataset",
    title: "Revert a dataset",
    description:
      "Put a dataset's settings (name, alias, enabled, schedule, skip-unchanged, run-after) back the way they were right after a version (from list_dataset_versions). The revert is a new version. Scope: write:datasets.",
    annotations: writeIdempotentAnnotations,
    input: { dataset_id: datasetId, version_id: versionId },
    request: (args, aid) => ({ method: "POST", path: datasetPath(aid, args, "/revert"), body: { versionId: Number(args.version_id) } }),
  },
  {
    name: "restore_dataset",
    title: "Restore a dataset",
    description:
      "Restore a deleted dataset with its models, tables, report specs, context, access and schedule; its BigQuery dataset was never touched. Scope: write:datasets.",
    annotations: writeIdempotentAnnotations,
    input: { dataset_id: datasetId },
    request: (args, aid) => ({ method: "POST", path: datasetPath(aid, args, "/restore"), body: {} }),
  },
  {
    name: "list_account_versions",
    title: "List account versions",
    description:
      "The account record's own history, newest first: each change with who made it, from where, the action and old and new values (secrets filtered). Scope: read:activity.",
    annotations: readAnnotations,
    input: { account_id: accountId, ...paging },
    request: (args, aid) => ({ method: "GET", path: `/accounts/${aid}/versions`, params: { page: args.page, per_page: args.per_page } }),
  },
  {
    name: "restore_account",
    title: "Restore an account",
    description:
      "Growth Nirvana support only: restore a deleted account with its members, connectors, datasets and the rest its delete soft-deleted. What the delete removed for good (API keys, tags, Aria connections, access groups, report runs) doesn't come back. Scope: write:accounts.",
    annotations: writeIdempotentAnnotations,
    input: { account_id: accountId },
    request: (args, aid) => ({ method: "POST", path: `/accounts/${aid}/restore`, body: {} }),
  },
];
