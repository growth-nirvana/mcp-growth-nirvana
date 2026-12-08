// The usage map: which models and connections an account's readers (Looker Studio reports,
// Connected Sheets, people, apps) actually use, from GN's latest snapshot of BigQuery job history,
// plus keep, pause and refresh. Spec tools, registered by server.js (registerSpecTools); the shape
// is described in connection-tools.js. Routes: /accounts/:account_id/usage (growth-nirvana-ui#3641).
// The account needs the usage map turned on (usage_map_not_enabled otherwise).
import { z } from "zod";
import { readAnnotations, writeAnnotations, writeIdempotentAnnotations } from "./tool-common.js";

const positiveId = z.union([z.string().regex(/^\d+$/, "a numeric id"), z.number().int().positive()]);
const page = { page: z.number().int().positive().optional(), per_page: z.number().int().positive().optional() };
const usagePath = (aid, suffix = "") => `/accounts/${aid}/usage${suffix}`;

export const USAGE_TOOLS = [
  {
    name: "get_usage_map",
    title: "Get the usage map",
    description:
      "Summary of the account's latest usage snapshot (40 days of BigQuery reads): models by status (used, upstream, unused, paused) with bytes per month, the readers (Looker Studio reports, Connected Sheets, people, apps) and connections by status. Scope: read:usage.",
    annotations: readAnnotations,
    input: {},
    request: (_args, aid) => ({ method: "GET", path: usagePath(aid) }),
  },
  {
    name: "list_unused_models",
    title: "List models by usage",
    description:
      "Models from the latest usage snapshot by status: unused (default), used, upstream (feeds a used one), paused, or all; comma-separate several (\"used,upstream\"). Largest bytes per month first, with full BigQuery table ids. Scope: read:usage.",
    annotations: readAnnotations,
    input: {
      status: z.string().regex(/^[a-z,]+$/).optional().describe("unused (default), used, upstream, paused, all, or a comma-separated mix."),
      min_bytes_per_month: z.number().int().nonnegative().optional(),
      ...page,
    },
    request: (args, aid) => ({
      method: "GET",
      path: usagePath(aid, "/models"),
      params: { status: args.status, min_bytes_per_month: args.min_bytes_per_month, page: args.page, per_page: args.per_page },
    }),
  },
  {
    name: "get_model_usage",
    title: "Get one model's usage",
    description:
      "One model's usage: status, its readers (Looker Studio reports, Connected Sheets, people, apps), upstream and downstream tables, schedule, runs per day and bytes per month. id is the data transformation id. Scope: read:usage.",
    annotations: readAnnotations,
    input: { id: positiveId.describe("The model's data transformation id (from list_unused_models or search_transformation_models).") },
    request: (args, aid) => ({ method: "GET", path: usagePath(aid, `/models/${String(args.id)}`) }),
  },
  {
    name: "list_connection_usage",
    title: "List connections by usage",
    description:
      "Fivetran connectors and Hotglue connections by usage status (in_use, unused_only, not_queried, no_tables, or all), with their BigQuery datasets; include_tables adds every queried table. Scope: read:usage.",
    annotations: readAnnotations,
    input: { status: z.string().regex(/^[a-z_,]+$/).optional(), include_tables: z.boolean().optional(), ...page },
    request: (args, aid) => ({
      method: "GET",
      path: usagePath(aid, "/connections"),
      params: {
        status: args.status,
        include_tables: args.include_tables ? "true" : undefined,
        page: args.page,
        per_page: args.per_page,
      },
    }),
  },
  {
    name: "set_keep",
    title: "Keep a model",
    description:
      "Keep a model by hand (keep: true) so it and everything upstream count as used, or stop keeping it (keep: false). Account admins only; show the user the change first. Scope: write:usage.",
    annotations: writeIdempotentAnnotations,
    input: { data_transformation_id: positiveId, keep: z.boolean().optional() },
    request: (args, aid) => ({
      method: "POST",
      path: usagePath(aid, "/keeps"),
      body: { data_transformation_id: Number(args.data_transformation_id), keep: args.keep ?? true },
    }),
  },
  {
    name: "pause_usage_items",
    title: "Pause models or connections",
    description:
      "Pause models (kind model) and Fivetran or Hotglue connections (kind fivetran, hotglue), or un-pause by pause id. A read in the next 30 days un-pauses and alerts. Account admins only; needs the user's explicit yes. Scope: write:usage.",
    annotations: writeAnnotations,
    input: {
      items: z.array(z.object({ kind: z.enum(["model", "fivetran", "hotglue"]), id: positiveId })).optional(),
      unpause_ids: z.array(positiveId).optional(),
    },
    request: (args, aid) => ({
      method: "POST",
      path: usagePath(aid, "/pauses"),
      body: {
        items: (args.items ?? []).map((item) => ({ kind: item.kind, id: Number(item.id) })),
        unpause_ids: (args.unpause_ids ?? []).map(Number),
      },
    }),
  },
  {
    name: "refresh_usage",
    title: "Refresh the usage map",
    description:
      "Queue a fresh collection of BigQuery job history and a new usage snapshot (a few minutes); get_usage_map shows building until it's done. Account admins only. Scope: write:usage.",
    annotations: writeIdempotentAnnotations,
    input: {},
    request: (_args, aid) => ({ method: "POST", path: usagePath(aid, "/refresh"), body: {} }),
  },
];
