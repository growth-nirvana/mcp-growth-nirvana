// Client tools for running a dataset's models and following the runs. Spec tools, registered by
// server.js (registerSpecTools); the shape is described in connection-tools.js. Routes:
// /accounts/:account_id/datasets/:dataset_id/executions (+ /cancel),
// /accounts/:account_id/data_transformations/:id/executions and
// /accounts/:account_id/data_transformation_executions/:id.
import { z } from "zod";
import {
  destructiveIdempotentAnnotations,
  readAnnotations,
  writeAnnotations,
} from "./tool-common.js";
import { numericId } from "./package-tools.js";

const datasetId = numericId("dataset_id").describe("The dataset (from list_datasets).");
const dataTransformationId = numericId("data_transformation_id").describe(
  "The model's data_transformation_id (from list_dataset_transformation_models or get_dataset_transformation_model), not its transformation model id.",
);

export const RUN_TOOLS = [
  {
    name: "run_dataset",
    title: "Run a dataset",
    description:
      "Build a dataset's models now (with their dependencies unless run_dependencies is false). Returns the queued run ids; follow each with get_run. already_running: one is going; disabled: the dataset is turned off. Scope: run:data_transformation_executions.",
    annotations: writeAnnotations,
    input: {
      dataset_id: datasetId,
      force: z.boolean().optional().describe("Rebuild even models whose inputs didn't change."),
      run_dependencies: z.boolean().optional().describe("Default true."),
    },
    request: (args, aid) => ({
      method: "POST",
      path: `/accounts/${aid}/datasets/${String(args.dataset_id)}/executions`,
      body: { force: args.force, run_dependencies: args.run_dependencies },
    }),
  },
  {
    name: "run_transformation_model",
    title: "Run a transformation model",
    description:
      "Build one model now (its dependencies too with run_dependencies true). Returns the run; follow it with get_run. already_running: one is going. Scope: run:data_transformation_executions.",
    annotations: writeAnnotations,
    input: {
      data_transformation_id: dataTransformationId,
      force: z.boolean().optional().describe("Rebuild even if its inputs didn't change."),
      run_dependencies: z.boolean().optional().describe("Default false."),
    },
    request: (args, aid) => ({
      method: "POST",
      path: `/accounts/${aid}/data_transformations/${String(args.data_transformation_id)}/executions`,
      body: { force: args.force, run_dependencies: args.run_dependencies },
    }),
  },
  {
    name: "get_run",
    title: "Get a run",
    description:
      "One model run: state (queued, running, succeeded, failed, skipped, cancelled), queued/started/finished times, failure or skip reason and BigQuery job id. Scope: read:data_transformations.",
    annotations: readAnnotations,
    input: { run_id: numericId("run_id").describe("A run id from run_dataset, run_transformation_model or list_model_runs.") },
    request: (args, aid) => ({ method: "GET", path: `/accounts/${aid}/data_transformation_executions/${String(args.run_id)}` }),
  },
  {
    name: "list_model_runs",
    title: "List model runs",
    description: "A model's runs, newest first, with state, times and failure reason. Scope: read:data_transformations.",
    annotations: readAnnotations,
    input: {
      data_transformation_id: dataTransformationId,
      page: z.number().int().positive().optional(),
      per_page: z.number().int().positive().max(100).optional(),
    },
    request: (args, aid) => ({
      method: "GET",
      path: `/accounts/${aid}/data_transformations/${String(args.data_transformation_id)}/executions`,
      params: { page: args.page, per_page: args.per_page },
    }),
  },
  {
    name: "cancel_dataset_run",
    title: "Cancel a dataset run",
    description:
      "Stop a dataset's queued and running model runs. Returns the cancelled run ids. Scope: run:data_transformation_executions.",
    annotations: destructiveIdempotentAnnotations,
    input: { dataset_id: datasetId },
    request: (args, aid) => ({
      method: "POST",
      path: `/accounts/${aid}/datasets/${String(args.dataset_id)}/executions/cancel`,
      body: {},
    }),
  },
];
