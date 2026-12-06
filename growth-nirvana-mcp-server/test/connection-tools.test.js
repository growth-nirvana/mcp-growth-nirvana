import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.js";
import { CONNECTION_TOOLS } from "../src/connection-tools.js";
import {
  destructiveAnnotations,
  destructiveIdempotentAnnotations,
  readAnnotations,
  writeAnnotations,
  writeIdempotentAnnotations,
} from "../src/tool-common.js";

function buildServer() {
  return createServer({
    baseUrl: "https://example.com/api/v1/mcp",
    apiKey: "secret",
    timeoutMs: 1000,
    maxRetries: 0,
  });
}

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(payload);
    },
  };
}

// Calls a tool with a mocked GN and returns the one request it made.
async function call(name, args) {
  const tool = buildServer()._registeredTools[name];
  const parsed = tool.inputSchema.parse(args);
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: new URL(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    return jsonResponse(200, { data: { ok: true }, errors: [] });
  };
  const result = await tool.handler(parsed);
  assert.equal(result.isError, undefined, `${name}: ${result.content?.[0]?.text}`);
  assert.equal(seen.length, 1, `${name}: one request`);
  return seen[0];
}

const ARIA = "/api/v1/mcp/accounts/42/connector_commands/aria";

const EXPECTED = {
  list_connections: readAnnotations,
  get_connection: readAnnotations,
  list_connection_runs: readAnnotations,
  list_connection_sources: readAnnotations,
  get_connection_history: readAnnotations,
  create_connection: writeAnnotations,
  start_sign_in: writeAnnotations,
  set_connection_accounts: writeIdempotentAnnotations,
  set_connection_streams: writeIdempotentAnnotations,
  update_connection_settings: writeIdempotentAnnotations,
  run_connection: writeAnnotations,
  backfill_connection: destructiveAnnotations,
  get_connection_schedule: readAnnotations,
  set_connection_schedule: writeIdempotentAnnotations,
  set_run_after: writeIdempotentAnnotations,
  restore_connection: writeIdempotentAnnotations,
  pause_connection: writeIdempotentAnnotations,
  resume_connection: writeIdempotentAnnotations,
  revert_connection: writeIdempotentAnnotations,
  delete_connection: destructiveIdempotentAnnotations,
  cancel_run: destructiveIdempotentAnnotations,
};

test("each connection tool is registered with its title and annotation set", () => {
  const tools = buildServer()._registeredTools;
  assert.deepEqual(CONNECTION_TOOLS.map((tool) => tool.name).sort(), Object.keys(EXPECTED).sort());
  for (const [name, annotations] of Object.entries(EXPECTED)) {
    assert.ok(tools[name], `${name} registered`);
    assert.ok(tools[name].title.length > 0, `${name} title`);
    assert.deepEqual(tools[name].annotations, annotations, `${name} annotations`);
    assert.ok(tools[name].description.length < 500, `${name}: description stays short`);
    assert.match(tools[name].description, /Scope: /, `${name} names its scope`);
  }
});

test("the catch-all command tools stay as they were", () => {
  const tools = buildServer()._registeredTools;
  assert.ok(tools.aria_connector_command);
  assert.ok(tools.hotglue_connector_command);
});

test("delete_connection says it pauses and can be restored for 30 days", () => {
  const { description } = buildServer()._registeredTools.delete_connection;
  assert.match(description, /paused/);
  assert.match(description, /restore_connection/);
  assert.match(description, /30 days/);
  assert.match(description, /admins and owners/);
  assert.match(description, /pause_connection/);
  assert.doesNotMatch(description, /staff only/);
});

test("connection ids must be aria_{id} or {id}", () => {
  const schema = buildServer()._registeredTools.get_connection.inputSchema;
  assert.equal(schema.safeParse({ connection_id: "aria_7" }).success, true);
  assert.equal(schema.safeParse({ connection_id: 7 }).success, true);
  assert.equal(schema.safeParse({ connection_id: "7/../../x" }).success, false);
  assert.equal(schema.safeParse({ connection_id: "hotglue_7" }).success, false);
});

test("list_connections reads the account's Aria connectors", async () => {
  const seen = await call("list_connections", { account_id: "42", q: "ads", per_page: 5 });
  assert.equal(seen.method, "GET");
  assert.equal(seen.url.pathname, "/api/v1/mcp/accounts/42/connectors");
  assert.equal(seen.url.searchParams.get("provider"), "aria");
  assert.equal(seen.url.searchParams.get("q"), "ads");
  assert.equal(seen.url.searchParams.get("per_page"), "5");
});

test("read tools map to their aria commands", async () => {
  for (const [name, args, command, payload] of [
    ["get_connection", { connection_id: "aria_7" }, "get_connection", { connection_id: "7" }],
    ["get_connection_history", { connection_id: 7 }, "list_connection_versions", { connection_id: "7" }],
    ["list_connection_sources", { source_name: "s3" }, "list_connector_types", { source_name: "s3" }],
    ["list_connection_sources", {}, "list_connector_types", {}],
  ]) {
    const seen = await call(name, { account_id: "42", ...args });
    assert.equal(seen.method, "POST", name);
    assert.equal(seen.url.pathname, ARIA, name);
    assert.deepEqual(seen.body, { command, payload }, name);
  }
});

test("list_connection_runs reads the connection's jobs", async () => {
  const seen = await call("list_connection_runs", { account_id: "42", connection_id: 7, count: 5 });
  assert.equal(seen.method, "GET");
  assert.equal(seen.url.pathname, "/api/v1/mcp/accounts/42/connectors/aria_7/jobs");
  assert.equal(seen.url.searchParams.get("count"), "5");
});

test("write tools map to their aria commands and payloads", async () => {
  for (const [name, args, command, payload] of [
    [
      "create_connection",
      { source_name: "google_ads", name: "Ads", start_date: "2026-10-01", config: { lookback_days: 7 } },
      "create_connection",
      { source_name: "google_ads", name: "Ads", start_date: "2026-10-01", config: { lookback_days: 7 } },
    ],
    ["start_sign_in", { connection_id: "aria_7" }, "start_authorization", { connection_id: "7" }],
    ["start_sign_in", { connection_id: "aria_7", kind: "oauth" }, "start_authorization", { connection_id: "7" }],
    ["start_sign_in", { connection_id: "aria_7", kind: "credential" }, "request_credentials", { connection_id: "7" }],
    ["start_sign_in", { connection_id: "aria_7", kind: "inbox" }, "get_inbox_address", { connection_id: "7" }],
    [
      "set_connection_accounts",
      { connection_id: 7, accounts: ["123", 456] },
      "configure_connection",
      { connection_id: "7", config: { accounts: ["123", "456"] } },
    ],
    ["set_connection_accounts", { connection_id: 7, accounts: "all" }, "configure_connection", { connection_id: "7", config: { accounts: "all" } }],
    [
      "set_connection_accounts",
      { connection_id: 7, accounts: "all", exclude: [9] },
      "configure_connection",
      { connection_id: "7", config: { accounts: { mode: "all", exclude: ["9"] } } },
    ],
    [
      "set_connection_streams",
      { connection_id: 7, streams: ["campaigns", "ads"] },
      "configure_connection",
      { connection_id: "7", streams: ["campaigns", "ads"] },
    ],
    ["set_connection_streams", { connection_id: 7, all_streams: true }, "configure_connection", { connection_id: "7", all_streams: true }],
    [
      "update_connection_settings",
      { connection_id: 7, name: "New", config: { lookback_days: null } },
      "configure_connection",
      { connection_id: "7", name: "New", config: { lookback_days: null } },
    ],
    ["restore_connection", { connection_id: "aria_7" }, "restore_connection", { connection_id: "7" }],
    ["pause_connection", { connection_id: "aria_7" }, "pause_connection", { connection_id: "7" }],
    ["resume_connection", { connection_id: 7 }, "resume_connection", { connection_id: "7" }],
    ["revert_connection", { connection_id: "aria_7", version_id: 31 }, "revert_connection", { connection_id: "7", version_id: "31" }],
    ["delete_connection", { connection_id: "aria_7" }, "delete_connection", { connection_id: "7" }],
    ["get_connection_schedule", { connection_id: "aria_7" }, "get_schedule", { connection_id: "7" }],
    [
      "set_connection_schedule",
      { connection_id: 7, cron: "0 6 * * *", timezone: "America/Chicago" },
      "set_schedule",
      { connection_id: "7", cron: "0 6 * * *", timezone: "America/Chicago" },
    ],
    ["set_connection_schedule", { connection_id: 7, cron: "" }, "set_schedule", { connection_id: "7", cron: "" }],
    [
      "set_run_after",
      { dataset_id: 12, connection_id: "aria_7", cron_expression: "", enabled: true },
      "set_run_after",
      { dataset_id: "12", connection_id: "7", cron_expression: "", enabled: true },
    ],
    ["set_run_after", { dataset_id: "12", connection_id: null }, "set_run_after", { dataset_id: "12", connection_id: null }],
    ["set_run_after", { dataset_id: 12, run_after_dataset_id: 13 }, "set_run_after", { dataset_id: "12", run_after_dataset_id: "13" }],
  ]) {
    const seen = await call(name, { account_id: "42", ...args });
    assert.equal(seen.method, "POST", name);
    assert.equal(seen.url.pathname, ARIA, name);
    assert.deepEqual(seen.body, { command, payload }, `${name} ${JSON.stringify(args)}`);
  }
});

test("run_connection and backfill_connection start a run on the connection's jobs", async () => {
  const run = await call("run_connection", { account_id: "42", connection_id: "aria_7", accounts: [123], streams: ["ads"], transform_only: false });
  assert.equal(run.method, "POST");
  assert.equal(run.url.pathname, "/api/v1/mcp/accounts/42/connectors/aria_7/jobs");
  assert.deepEqual(run.body, { accounts: ["123"], streams: ["ads"], transformOnly: false });

  const backfill = await call("backfill_connection", { account_id: "42", connection_id: 7, start_date: "2026-10-01", end_date: "2026-10-07" });
  assert.equal(backfill.method, "POST");
  assert.equal(backfill.url.pathname, "/api/v1/mcp/accounts/42/connectors/aria_7/jobs");
  assert.deepEqual(backfill.body, { overrideStartDate: "2026-10-01", overrideEndDate: "2026-10-07" });

  const schema = buildServer()._registeredTools.backfill_connection.inputSchema;
  assert.equal(schema.safeParse({ connection_id: 7 }).success, false, "start_date is required");
});

test("cancel_run stops the connection's running sync", async () => {
  const seen = await call("cancel_run", { account_id: "42", connection_id: "aria_7" });
  assert.equal(seen.method, "POST");
  assert.equal(seen.url.pathname, "/api/v1/mcp/accounts/42/connectors/aria_7/jobs/kill");
});

test("set_connection_schedule with enabled alone keeps the current cron and timezone", async () => {
  const tool = buildServer()._registeredTools.set_connection_schedule;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    if (body.command === "get_schedule") {
      return jsonResponse(200, { data: { connector_id: "aria_7", schedule: { cron: "0 6 * * *", timezone: "Europe/London", enabled: true } }, errors: [] });
    }
    return jsonResponse(202, { data: { status: "saving" }, errors: [] });
  };
  const result = await tool.handler({ account_id: "42", connection_id: "aria_7", enabled: false });
  assert.equal(result.isError, undefined);
  assert.deepEqual(seen, [
    { command: "get_schedule", payload: { connection_id: "7" } },
    { command: "set_schedule", payload: { connection_id: "7", cron: "0 6 * * *", timezone: "Europe/London", enabled: false } },
  ]);
});

test("set_connection_schedule refuses enabled alone when there is no schedule, and an empty call", async () => {
  const tool = buildServer()._registeredTools.set_connection_schedule;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push(JSON.parse(init.body).command);
    return jsonResponse(200, { data: { connector_id: "aria_7", schedule: null }, errors: [] });
  };
  const none = await tool.handler({ account_id: "42", connection_id: 7, enabled: true });
  assert.equal(none.isError, true);
  assert.match(none.content[0].text, /no_schedule/);
  assert.deepEqual(seen, ["get_schedule"]);

  const empty = await tool.handler({ account_id: "42", connection_id: 7 });
  assert.equal(empty.isError, true);
  assert.match(empty.content[0].text, /nothing_to_change/);
  assert.deepEqual(seen, ["get_schedule"]);
});
