// Client tools for the account's data connections (Aria), one tool per action. Each is a plain
// spec that server.js registers (registerSpecTools):
//
//   { name, title, description, annotations, input: { zod fields }, request(args, accountId) }
//
// account_id is added to input for every tool; request returns { method, path, params?, body? }
// for GN's MCP API. A tool that needs more than one call gives run(args, accountId, request)
// instead, where request(route) sends one route and returns GN's body. The result goes through the same result-size handling as every other tool.
// Most map to one aria_connector_command command (POST /accounts/:id/connector_commands/aria,
// same scopes); runs map to the connector jobs routes (connectors/aria_{id}/jobs).
import { z } from "zod";
import {
  destructiveAnnotations,
  destructiveIdempotentAnnotations,
  jsonObject,
  readAnnotations,
  writeAnnotations,
  writeIdempotentAnnotations,
} from "./tool-common.js";

const connectionId = z
  .union([z.string().regex(/^(aria_)?\d+$/, "aria_{id} or {id}"), z.number().int().positive()])
  .describe("The connection: aria_{id} or {id} (from list_connections).");
const dateField = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");

// The bare numeric id, for an aria_connector_command payload.
function bareId(value) {
  return String(value).replace(/^aria_/, "");
}

function ariaCommand(accountId, command, payload) {
  const body = Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined));
  return { method: "POST", path: `/accounts/${accountId}/connector_commands/aria`, body: { command, payload: body } };
}

function jobsPath(accountId, id, suffix = "") {
  return `/accounts/${accountId}/connectors/aria_${bareId(id)}/jobs${suffix}`;
}

// accounts: "all", a list of ids, or "all" but some (exclude).
export function accountsSelection(args) {
  if (args.accounts === "all") {
    const exclude = (args.exclude ?? []).map(String);
    return exclude.length ? { mode: "all", exclude } : "all";
  }
  return args.accounts.map(String);
}

const SIGN_IN_COMMANDS = {
  oauth: "start_authorization",
  credential: "request_credentials",
  inbox: "get_inbox_address",
};

export const CONNECTION_TOOLS = [
  {
    name: "list_connections",
    title: "List connections",
    description:
      "The account's data connections (ids aria_{id}) with run status and step, last error, schedule, accounts and streams. Scope: read:connectors.",
    annotations: readAnnotations,
    input: {
      q: z.string().optional(),
      status: z.string().optional(),
      page: z.number().int().positive().optional(),
      per_page: z.number().int().positive().optional(),
    },
    request: (args, accountId) => ({
      method: "GET",
      path: `/accounts/${accountId}/connectors`,
      params: { provider: "aria", q: args.q, status: args.status, page: args.page, per_page: args.per_page },
    }),
  },
  {
    name: "get_connection",
    title: "Get a connection",
    description:
      "One connection: settings (no secrets), signed_in and auth_status, streams, schedule, last runs and the datasets that run after it. Scope: read:aria_connections.",
    annotations: readAnnotations,
    input: { connection_id: connectionId },
    request: (args, accountId) => ariaCommand(accountId, "get_connection", { connection_id: bareId(args.connection_id) }),
  },
  {
    name: "list_connection_runs",
    title: "List connection runs",
    description:
      "A connection's sync runs, newest first: status, trigger, error, records, tables and times. Scope: read:connectors.",
    annotations: readAnnotations,
    input: {
      connection_id: connectionId,
      count: z.number().int().positive().max(100).optional(),
      page: z.number().int().positive().optional(),
      from: z.string().optional(),
      to: z.string().optional(),
    },
    request: (args, accountId) => ({
      method: "GET",
      path: jobsPath(accountId, args.connection_id),
      params: { count: args.count, page: args.page, from: args.from, to: args.to },
    }),
  },
  {
    name: "list_connection_sources",
    title: "List connection sources",
    description:
      "The sources a connection can be made for, each with how it signs in (oauth, credential, inbox, none), required settings and streams. Pass source_name for one source's full settings schema. Scope: read:aria_connections.",
    annotations: readAnnotations,
    input: {
      source_name: z
        .string()
        .optional()
        .describe("google_ads, google_analytics_4, facebook_ads, hubspot, linkedin_ads, tiktok_ads, s3, google_sheets... or a runner connector key."),
    },
    request: (args, accountId) => ariaCommand(accountId, "list_connector_types", { source_name: args.source_name }),
  },
  {
    name: "get_connection_history",
    title: "Get connection history",
    description:
      "A connection's versions, newest first: each settings change, delete and restore, who made it and what changed. Works for deleted connections. Scope: read:aria_connections.",
    annotations: readAnnotations,
    input: { connection_id: connectionId },
    request: (args, accountId) =>
      ariaCommand(accountId, "list_connection_versions", { connection_id: bareId(args.connection_id) }),
  },
  {
    name: "create_connection",
    title: "Create a connection",
    description:
      "Create a connection for a source; it syncs to the account's BigQuery once signed in. Returns its id and next step. Use list_connection_sources first for the source's settings. Never put a login, password, token or key in config. Scope: write:aria_connections.",
    annotations: writeAnnotations,
    input: {
      source_name: z.string().min(1),
      name: z.string().optional(),
      start_date: dateField.optional().describe("YYYY-MM-DD; default 30 days ago."),
      config: jsonObject.optional().describe("The source's settings, from list_connection_sources' config_schema."),
    },
    request: (args, accountId) =>
      ariaCommand(accountId, "create_connection", {
        source_name: args.source_name,
        name: args.name,
        start_date: args.start_date,
        config: args.config,
      }),
  },
  {
    name: "start_sign_in",
    title: "Start a sign-in",
    description:
      "Get the link or address a person uses to sign a connection in, by the source's sign-in kind: oauth (a sign-in link, 7 days, no GN login needed), credential (a one-time page to type the login), inbox (the address to send report emails to). Links are shown once. On a connection that already signed in it signs in again and keeps its settings and data. Scope: write:aria_connections.",
    annotations: writeAnnotations,
    input: {
      connection_id: connectionId,
      kind: z.enum(["oauth", "credential", "inbox"]).optional().describe("The source's sign_in kind; default oauth."),
    },
    request: (args, accountId) =>
      ariaCommand(accountId, SIGN_IN_COMMANDS[args.kind ?? "oauth"], { connection_id: bareId(args.connection_id) }),
  },
  {
    name: "set_connection_accounts",
    title: "Set connection accounts",
    description:
      "Choose which ad accounts or properties a connection syncs: \"all\" (every account the sign-in sees, new ones too, minus exclude) or a list of ids. Ids the sign-in can't see are refused. Each change is a version revert_connection can undo. Scope: write:aria_connections.",
    annotations: writeIdempotentAnnotations,
    input: {
      connection_id: connectionId,
      accounts: z.union([z.literal("all"), z.array(z.union([z.string().min(1), z.number()])).min(1)]),
      exclude: z.array(z.union([z.string().min(1), z.number()])).optional().describe("With accounts \"all\": ids to leave out."),
    },
    request: (args, accountId) =>
      ariaCommand(accountId, "configure_connection", {
        connection_id: bareId(args.connection_id),
        config: { accounts: accountsSelection(args) },
      }),
  },
  {
    name: "set_connection_streams",
    title: "Set connection streams",
    description:
      "Choose which streams (tables) a connection syncs: a list, or all_streams true for every stream including new ones. Each change is a version revert_connection can undo. Scope: write:aria_connections.",
    annotations: writeIdempotentAnnotations,
    input: {
      connection_id: connectionId,
      streams: z.array(z.string().min(1)).min(1).optional(),
      all_streams: z.literal(true).optional(),
    },
    request: (args, accountId) =>
      ariaCommand(accountId, "configure_connection", {
        connection_id: bareId(args.connection_id),
        streams: args.all_streams ? undefined : args.streams,
        all_streams: args.all_streams,
      }),
  },
  {
    name: "update_connection_settings",
    title: "Update connection settings",
    description:
      "Change a connection's name, start date or settings. Only the config keys given change; null removes one. Never a login, password, token or key. Each change is a version revert_connection can undo. GA4 custom reports (config.reports_list) take dimensionFilter / metricFilter; a report whose fields or filters change is pulled again. Scope: write:aria_connections.",
    annotations: writeIdempotentAnnotations,
    input: {
      connection_id: connectionId,
      name: z.string().min(1).optional(),
      start_date: dateField.optional(),
      config: jsonObject
        .optional()
        .describe(
          "Settings keys to set (null removes one), from list_connection_sources' config_schema. " +
            "GA4 reports_list (the whole list): [{name, dimensions, metrics, dimensionFilter?, metricFilter?}]; a filter is a GA4 FilterExpression in the API's JSON or the proto field names (andGroup or and_group, fieldName or field_name), " +
            'e.g. only download events: {"dimensionFilter": {"filter": {"fieldName": "eventName", "stringFilter": {"matchType": "FULL_REGEXP", "value": ".*download.*"}}}}. get_guide("connections") has more.',
        ),
    },
    request: (args, accountId) =>
      ariaCommand(accountId, "configure_connection", {
        connection_id: bareId(args.connection_id),
        name: args.name,
        start_date: args.start_date,
        config: args.config,
      }),
  },
  {
    name: "get_connection_schedule",
    title: "Get connection schedule",
    description: "A connection's sync schedule: cron, timezone and enabled, or null when it has none. Scope: read:aria_connections.",
    annotations: readAnnotations,
    input: { connection_id: connectionId },
    request: (args, accountId) => ariaCommand(accountId, "get_schedule", { connection_id: bareId(args.connection_id) }),
  },
  {
    name: "set_connection_schedule",
    title: "Set connection schedule",
    description:
      "Set when a connection syncs: cron (and timezone, default UTC) sets it; enabled false or true alone turns the current schedule off or on; cron \"\" removes it. Scope: write:aria_connections.",
    annotations: writeIdempotentAnnotations,
    input: {
      connection_id: connectionId,
      cron: z.string().optional().describe("Cron expression, e.g. 0 6 * * *; \"\" removes the schedule."),
      timezone: z.string().optional().describe("IANA time zone; default UTC, or the current one when only enabled is given."),
      enabled: z.boolean().optional(),
    },
    run: async (args, accountId, request) => {
      const connection_id = bareId(args.connection_id);
      let { cron, timezone } = args;
      if (cron === undefined) {
        if (args.enabled === undefined) {
          throw Object.assign(new Error("Give cron, or enabled to turn the current schedule on or off"), { code: "nothing_to_change" });
        }
        const current = await request(ariaCommand(accountId, "get_schedule", { connection_id }));
        const schedule = current?.data?.schedule;
        if (!schedule?.cron) {
          throw Object.assign(new Error("This connection has no schedule; give cron to set one"), { code: "no_schedule" });
        }
        cron = schedule.cron;
        timezone = timezone ?? schedule.timezone;
      }
      return request(ariaCommand(accountId, "set_schedule", { connection_id, cron, timezone, enabled: args.enabled }));
    },
  },
  {
    name: "set_run_after",
    title: "Set run-after",
    description:
      "Make a dataset run after each sync of a connection that loaded rows (connection_id), or after each successful run of another dataset (run_after_dataset_id); connection_id null turns it off. Needs the manager role. Scope: write:aria_connections.",
    annotations: writeIdempotentAnnotations,
    input: {
      dataset_id: z.union([z.string().regex(/^\d+$/), z.number().int().positive()]),
      connection_id: connectionId.nullable().optional(),
      run_after_dataset_id: z.union([z.string().regex(/^\d+$/), z.number().int().positive()]).optional(),
      cron_expression: z.string().optional().describe("The dataset's own schedule too; \"\" removes it."),
      enabled: z.boolean().optional(),
    },
    request: (args, accountId) =>
      ariaCommand(accountId, "set_run_after", {
        dataset_id: String(args.dataset_id),
        connection_id: args.connection_id === undefined || args.connection_id === null ? args.connection_id : bareId(args.connection_id),
        run_after_dataset_id: args.run_after_dataset_id === undefined ? undefined : String(args.run_after_dataset_id),
        cron_expression: args.cron_expression,
        enabled: args.enabled,
      }),
  },
  {
    name: "run_connection",
    title: "Run a connection",
    description:
      "Start a sync now, optionally for some of its accounts or streams, or transform_only. Runs in the background; check list_connection_runs. Scope: write:hotglue_connections.",
    annotations: writeAnnotations,
    input: {
      connection_id: connectionId,
      accounts: z.array(z.union([z.string().min(1), z.number()])).optional(),
      streams: z.array(z.string().min(1)).optional(),
      transform_only: z.boolean().optional(),
    },
    request: (args, accountId) => ({
      method: "POST",
      path: jobsPath(accountId, args.connection_id),
      body: { accounts: args.accounts?.map(String), streams: args.streams, transformOnly: args.transform_only },
    }),
  },
  {
    name: "backfill_connection",
    title: "Backfill a connection",
    description:
      "Re-sync a date range now (start_date to end_date, default today), optionally for some accounts or streams; the range's data is replaced and the bookmarks reset. Runs in the background; check list_connection_runs. Scope: write:hotglue_connections.",
    annotations: destructiveAnnotations,
    input: {
      connection_id: connectionId,
      start_date: dateField,
      end_date: dateField.optional(),
      accounts: z.array(z.union([z.string().min(1), z.number()])).optional(),
      streams: z.array(z.string().min(1)).optional(),
    },
    request: (args, accountId) => ({
      method: "POST",
      path: jobsPath(accountId, args.connection_id),
      body: {
        overrideStartDate: args.start_date,
        overrideEndDate: args.end_date,
        accounts: args.accounts?.map(String),
        streams: args.streams,
      },
    }),
  },
  {
    name: "pause_connection",
    title: "Pause a connection",
    description:
      "Stop a connection's scheduled syncs, keeping its settings, sign-in and data; resume_connection turns them back on. Scope: write:aria_connections.",
    annotations: writeIdempotentAnnotations,
    input: { connection_id: connectionId },
    request: (args, accountId) => ariaCommand(accountId, "pause_connection", { connection_id: bareId(args.connection_id) }),
  },
  {
    name: "resume_connection",
    title: "Resume a connection",
    description: "Turn a paused connection's scheduled syncs back on. Scope: write:aria_connections.",
    annotations: writeIdempotentAnnotations,
    input: { connection_id: connectionId },
    request: (args, accountId) => ariaCommand(accountId, "resume_connection", { connection_id: bareId(args.connection_id) }),
  },
  {
    name: "restore_connection",
    title: "Restore a connection",
    description:
      "Bring back a deleted connection, within 30 days of the delete, with its settings, schedule and history. Scope: write:aria_connections.",
    annotations: writeIdempotentAnnotations,
    input: { connection_id: connectionId },
    request: (args, accountId) => ariaCommand(accountId, "restore_connection", { connection_id: bareId(args.connection_id) }),
  },
  {
    name: "revert_connection",
    title: "Revert a connection",
    description:
      "Put a connection's name, settings and schedule back to how they were right after a version (from get_connection_history). The revert is a new version. Scope: write:aria_connections.",
    annotations: writeIdempotentAnnotations,
    input: {
      connection_id: connectionId,
      version_id: z.union([z.string().min(1), z.number().int()]),
    },
    request: (args, accountId) =>
      ariaCommand(accountId, "revert_connection", {
        connection_id: bareId(args.connection_id),
        version_id: String(args.version_id),
      }),
  },
  {
    name: "delete_connection",
    title: "Delete a connection",
    description:
      "Delete a connection: it stops syncing and is paused, and restore_connection can bring it back for 30 days; after that it is purged. Its BigQuery data is kept. Refused while a sync runs. Account admins and owners can delete; managers can pause_connection instead. Scope: write:aria_connections.",
    annotations: destructiveIdempotentAnnotations,
    input: { connection_id: connectionId },
    request: (args, accountId) => ariaCommand(accountId, "delete_connection", { connection_id: bareId(args.connection_id) }),
  },
  {
    name: "cancel_run",
    title: "Cancel a run",
    description: "Stop a connection's running sync. Scope: write:hotglue_connections.",
    annotations: destructiveIdempotentAnnotations,
    input: { connection_id: connectionId, reason: z.string().optional() },
    request: (args, accountId) => ({
      method: "POST",
      path: jobsPath(accountId, args.connection_id, "/kill"),
      body: { reason: args.reason },
    }),
  },
];
