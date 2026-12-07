// Client tools for organizations (one client's accounts) and the account record itself: see the
// organization, create, rename and archive accounts. Spec tools, registered by server.js
// (registerSpecTools); the shape is described in connection-tools.js. Routes from
// growth-nirvana-ui#3881. restore_account (undo an archive) is in restore-tools.js.
import { z } from "zod";
import {
  destructiveAnnotations,
  explicitAccountId,
  readAnnotations,
  writeAnnotations,
  writeIdempotentAnnotations,
} from "./tool-common.js";

const organizationId = z
  .union([z.string().regex(/^\d+$/, "a numeric organization id"), z.number().int().positive()])
  .describe("The organization (from get_my_organization).");

export const ORGANIZATION_TOOLS = [
  {
    name: "get_my_organization",
    title: "Get my organization",
    description:
      "The signed-in user's organization: its name, the user's organization role (owner, admin or none), whether they can add accounts, and its accounts with the user's role in each. With several organizations, the error lists them for get_organization. Scope: read:accounts.",
    annotations: readAnnotations,
    global: true,
    input: {},
    request: () => ({ method: "GET", path: "/organizations/current" }),
  },
  {
    name: "get_organization",
    title: "Get an organization",
    description: "One organization by id, as get_my_organization returns it. Scope: read:accounts.",
    annotations: readAnnotations,
    global: true,
    input: { organization_id: organizationId },
    request: (args) => ({ method: "GET", path: `/organizations/${String(args.organization_id)}` }),
  },
  {
    name: "create_account",
    title: "Create an account",
    description:
      "Organization owners and admins: add an account to the organization; the caller becomes its owner. Its BigQuery dataset is set up in the background (get_my_organization shows it completed when ready). An account with that exact name already in the organization is returned instead of a second one. Scope: write:accounts.",
    annotations: writeAnnotations,
    global: true,
    input: {
      organization_id: organizationId,
      name: z.string().trim().min(1),
      gcp_dataset_location: z.enum(["US", "EU"]).optional().describe("Where its BigQuery data lives; default US."),
    },
    request: (args) => ({
      method: "POST",
      path: `/organizations/${String(args.organization_id)}/accounts`,
      body: { name: args.name, gcp_dataset_location: args.gcp_dataset_location },
    }),
  },
  {
    name: "rename_account",
    title: "Rename an account",
    description:
      "Account admins and owners: rename the account. Another account in the same organization can't have the same name. Scope: write:accounts.",
    annotations: writeIdempotentAnnotations,
    input: { account_id: explicitAccountId, name: z.string().trim().min(1) },
    request: (args, aid) => ({ method: "PATCH", path: `/accounts/${aid}`, body: { name: args.name } }),
  },
  {
    name: "archive_account",
    title: "Archive an account",
    description:
      "Account owners: archive the account; confirm_name must be its exact name. Refused while it still has connections, API keys, report templates or anything else archiving would remove for good (the error lists them). restore_account brings it back within 30 days. Scope: write:accounts.",
    annotations: destructiveAnnotations,
    input: { account_id: explicitAccountId, confirm_name: z.string().min(1) },
    request: (args, aid) => ({ method: "POST", path: `/accounts/${aid}/archive`, body: { confirm_name: args.confirm_name } }),
  },
];
