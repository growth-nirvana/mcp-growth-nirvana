// Client tools for a dataset's transformation models: create, update, delete, versions, revert
// and restore. Spec tools, registered by server.js (registerSpecTools); the shape is described in
// connection-tools.js. Routes: /accounts/:account_id/datasets/:dataset_id/transformation_models
// (create/update/delete on GN main; versions, revert, restore and kept-30-days deletes in
// growth-nirvana-ui#3878). Listing deleted models is list_dataset_transformation_models deleted: true.
import { z } from "zod";
import {
  destructiveAnnotations,
  readAnnotations,
  writeAnnotations,
  writeIdempotentAnnotations,
} from "./tool-common.js";
import { numericId } from "./package-tools.js";

const datasetId = numericId("dataset_id").describe("The dataset (from list_datasets).");
const modelId = numericId("transformation_model_id").describe("The model (from list_dataset_transformation_models).");

// The model's fields GN writes (TransformationModelWriteService); name only on create.
const modelFields = {
  query: z.string().min(1).optional().describe("The model's SQL (Liquid allowed). Dry-run it first."),
  description: z.string().optional(),
  slug: z.string().optional(),
  set_destination_table: z.boolean().optional(),
  run_location: z.string().optional(),
  active: z.boolean().optional(),
  skip_unchanged: z.boolean().optional(),
  rebuild_every_hours: z.number().int().positive().optional(),
  folder_id: numericId("folder_id").optional(),
};
const FIELD_KEYS = Object.keys(modelFields).filter((key) => key !== "folder_id");

function modelsPath(accountId, args, suffix = "") {
  return `/accounts/${accountId}/datasets/${String(args.dataset_id)}/transformation_models${suffix}`;
}

function modelPath(accountId, args, suffix = "") {
  return modelsPath(accountId, args, `/${String(args.transformation_model_id)}${suffix}`);
}

export function transformationModelBody(args, { withName }) {
  const keys = withName ? ["name", ...FIELD_KEYS] : FIELD_KEYS;
  const fields = Object.fromEntries(keys.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]));
  const body = { data_transformation: fields };
  if (args.folder_id !== undefined) body.transformation_model = { folder_id: Number(args.folder_id) };
  return body;
}

export const TRANSFORMATION_TOOLS = [
  {
    name: "create_transformation_model",
    title: "Create a transformation model",
    description:
      "Add a SQL model to a dataset; it builds on the dataset's next run. Dry-run the SQL first (create_dry_run). Scope: write:transformation_models.",
    annotations: writeAnnotations,
    input: { dataset_id: datasetId, name: z.string().min(1), ...modelFields, query: z.string().min(1) },
    request: (args, accountId) => ({
      method: "POST",
      path: modelsPath(accountId, args),
      body: transformationModelBody(args, { withName: true }),
    }),
  },
  {
    name: "update_transformation_model",
    title: "Update a transformation model",
    description:
      "Change a model's SQL or settings (the name can't change). Dry-run new SQL first. Each change is a version revert_transformation_model can undo. Scope: write:transformation_models.",
    annotations: writeIdempotentAnnotations,
    input: { dataset_id: datasetId, transformation_model_id: modelId, ...modelFields },
    request: (args, accountId) => ({
      method: "PATCH",
      path: modelPath(accountId, args),
      body: transformationModelBody(args, { withName: false }),
    }),
  },
  {
    name: "delete_transformation_model",
    title: "Delete a transformation model",
    description:
      "Delete a model: it stops building. It and its BigQuery table are kept for 30 days, and restore_transformation_model brings them back until then. Scope: write:transformation_models.",
    annotations: destructiveAnnotations,
    input: { dataset_id: datasetId, transformation_model_id: modelId },
    request: (args, accountId) => ({ method: "DELETE", path: modelPath(accountId, args) }),
  },
  {
    name: "list_transformation_model_versions",
    title: "List transformation model versions",
    description:
      "A model's SQL and settings versions, newest first, with who made each; a deleted model's too. include_state adds each version's SQL and settings. Scope: read:transformation_models.",
    annotations: readAnnotations,
    input: { dataset_id: datasetId, transformation_model_id: modelId, include_state: z.boolean().optional() },
    request: (args, accountId) => ({
      method: "GET",
      path: modelPath(accountId, args, "/versions"),
      params: { include_state: args.include_state === undefined ? undefined : String(args.include_state) },
    }),
  },
  {
    name: "revert_transformation_model",
    title: "Revert a transformation model",
    description:
      "Put a model's SQL and settings back the way they were right after a version (from list_transformation_model_versions); a deleted model is restored first. The revert is a new version. Scope: write:transformation_models.",
    annotations: writeIdempotentAnnotations,
    input: { dataset_id: datasetId, transformation_model_id: modelId, version_id: numericId("version_id") },
    request: (args, accountId) => ({
      method: "POST",
      path: modelPath(accountId, args, "/revert"),
      body: { version_id: Number(args.version_id) },
    }),
  },
  {
    name: "restore_transformation_model",
    title: "Restore a transformation model",
    description:
      "Bring back a deleted model with its BigQuery table, within 30 days of the delete. Scope: write:transformation_models.",
    annotations: writeIdempotentAnnotations,
    input: { dataset_id: datasetId, transformation_model_id: modelId },
    request: (args, accountId) => ({ method: "POST", path: modelPath(accountId, args, "/restore"), body: {} }),
  },
];
