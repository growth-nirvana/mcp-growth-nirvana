// Custom dimensions: rules kept in GN that label a text value (a campaign name to its programme),
// versioned, and published as one BigQuery function per dimension that models call as
// {{ dimensions.<name> }}(column). Spec tools, registered by server.js (registerSpecTools); the
// shape is described in connection-tools.js. Routes from growth-nirvana-ui#3914.
import { z } from "zod";
import {
  destructiveAnnotations,
  readAnnotations,
  writeAnnotations,
  writeIdempotentAnnotations,
} from "./tool-common.js";
import { numericId } from "./package-tools.js";

const dimensionId = z
  .union([z.string().regex(/^[A-Za-z0-9_-]+$/, "a custom dimension id such as cdim_12"), z.number().int().positive()])
  .describe("The custom dimension (cdim_<n>, from list_custom_dimensions).");
const definition = z
  .object({
    rules: z
      .array(z.object({ value: z.string().describe("The label."), contains: z.array(z.string()).describe("Texts; a value containing any of them (case ignored) gets the label.") }))
      .describe("Tried in order; the first match wins."),
    emptyValue: z.string().optional().describe("Label for NULL or blank values."),
    defaultValue: z.string().optional().describe("Label when no rule matches."),
  })
  .describe("The rules. Send the whole list; it replaces the draft's.");
const source = z
  .object({ warehouseTableId: z.number().int().positive().optional(), column: z.string().optional() })
  .describe("The table (warehouse table id) and column the rules are written against.");
const paging = {
  page: z.number().int().positive().optional(),
  per_page: z.number().int().positive().max(100).optional(),
};
const path = (aid, args, suffix = "") => `/accounts/${aid}/custom_dimensions/${String(args.custom_dimension_id)}${suffix}`;
const pick = (args, keys) => Object.fromEntries(keys.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]));

export const DIMENSION_TOOLS = [
  {
    name: "list_custom_dimensions",
    title: "List custom dimensions",
    description:
      "The account's custom dimensions: rules kept in GN that label a text value (a campaign name to its programme, say), each published as a BigQuery function models call as {{ dimensions.<name> }}(column). deleted: true lists deleted ones. Scope: read:transformation_models.",
    annotations: readAnnotations,
    input: { deleted: z.boolean().optional(), ...paging },
    request: (args, aid) => ({ method: "GET", path: `/accounts/${aid}/custom_dimensions`, params: { deleted: args.deleted, page: args.page, per_page: args.per_page } }),
  },
  {
    name: "get_custom_dimension",
    title: "Get a custom dimension",
    description:
      "One custom dimension: its draft rules, the published version (rules, who, when, note), the source column and the models whose SQL calls it. Scope: read:transformation_models.",
    annotations: readAnnotations,
    input: { custom_dimension_id: dimensionId },
    request: (args, aid) => ({ method: "GET", path: path(aid, args) }),
  },
  {
    name: "create_custom_dimension",
    title: "Create a custom dimension",
    description:
      "Create a custom dimension as a draft; publish_custom_dimension makes it callable. name is what models write ({{ dimensions.<name> }}): lowercase letters, digits and _. Use one instead of copying a CASE that labels values into several models. Scope: write:transformation_models.",
    annotations: writeAnnotations,
    input: {
      name: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, "lowercase letters, digits and _, starting with a letter"),
      label: z.string().optional(),
      description: z.string().optional(),
      source: source.optional(),
      definition: definition.optional(),
    },
    request: (args, aid) => ({ method: "POST", path: `/accounts/${aid}/custom_dimensions`, body: { customDimension: pick(args, ["name", "label", "description", "source", "definition"]) } }),
  },
  {
    name: "update_custom_dimension",
    title: "Update a custom dimension's draft",
    description:
      "Edit a custom dimension's draft: label, description, source or rules. Models keep running the published version until publish_custom_dimension. Each edit is a version. Scope: write:transformation_models.",
    annotations: writeIdempotentAnnotations,
    input: { custom_dimension_id: dimensionId, label: z.string().optional(), description: z.string().optional(), source: source.optional(), definition: definition.optional() },
    request: (args, aid) => ({ method: "PATCH", path: path(aid, args), body: { customDimension: pick(args, ["label", "description", "source", "definition"]) } }),
  },
  {
    name: "preview_custom_dimension",
    title: "Preview a custom dimension's labels",
    description:
      "Label a list of values with the draft rules (or a definition sent here) without saving or running BigQuery: each value's label and rule, and counts per label. Use it to check rules against real values before publishing. Scope: read:transformation_models.",
    annotations: readAnnotations,
    input: { custom_dimension_id: dimensionId, values: z.array(z.string()).max(5000), definition: definition.optional() },
    request: (args, aid) => ({ method: "POST", path: path(aid, args, "/preview"), body: pick(args, ["values", "definition"]) }),
  },
  {
    name: "publish_custom_dimension",
    title: "Publish a custom dimension",
    description:
      "Write the draft as the BigQuery function models call and, unless rebuild is false, rebuild the datasets whose models call it. Changes client tables: needs the user's explicit yes. Scope: write:transformation_models.",
    annotations: writeAnnotations,
    input: { custom_dimension_id: dimensionId, note: z.string().optional().describe("Why, kept with the version."), rebuild: z.boolean().optional() },
    request: (args, aid) => ({ method: "POST", path: path(aid, args, "/publish"), body: pick(args, ["note", "rebuild"]) }),
  },
  {
    name: "list_custom_dimension_versions",
    title: "List custom dimension versions",
    description:
      "A custom dimension's history, newest first (deleted ones too): each change with who made it, from where (page or MCP tool), what changed, and whether revert_custom_dimension can put it back. Scope: read:transformation_models.",
    annotations: readAnnotations,
    input: { custom_dimension_id: dimensionId, ...paging },
    request: (args, aid) => ({ method: "GET", path: path(aid, args, "/versions"), params: { page: args.page, per_page: args.per_page } }),
  },
  {
    name: "revert_custom_dimension",
    title: "Revert a custom dimension",
    description:
      "Put a custom dimension's draft (label, description, source and rules) back the way it was right after a version. The revert is a new version; publish to make it live. Scope: write:transformation_models.",
    annotations: writeIdempotentAnnotations,
    input: { custom_dimension_id: dimensionId, version_id: numericId("version_id").describe("A revertable version's id.") },
    request: (args, aid) => ({ method: "POST", path: path(aid, args, "/revert"), body: { versionId: Number(args.version_id) } }),
  },
  {
    name: "delete_custom_dimension",
    title: "Delete a custom dimension",
    description:
      "Delete a custom dimension: hidden, and new SQL can't call it. The BigQuery function stays so models that call it keep building; restore_custom_dimension brings it back. Scope: write:transformation_models.",
    annotations: destructiveAnnotations,
    input: { custom_dimension_id: dimensionId },
    request: (args, aid) => ({ method: "DELETE", path: path(aid, args) }),
  },
  {
    name: "restore_custom_dimension",
    title: "Restore a custom dimension",
    description: "Restore a deleted custom dimension. Refused while another one has its name. Scope: write:transformation_models.",
    annotations: writeIdempotentAnnotations,
    input: { custom_dimension_id: dimensionId },
    request: (args, aid) => ({ method: "POST", path: path(aid, args, "/restore"), body: {} }),
  },
];
