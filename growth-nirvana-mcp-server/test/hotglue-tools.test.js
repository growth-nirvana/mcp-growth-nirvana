import test from "node:test";
import assert from "node:assert/strict";
import { createServer, HOTGLUE_COMMANDS } from "../src/server.js";
import { destructiveAnnotations } from "../src/tool-common.js";

function buildServer() {
  return createServer({ baseUrl: "https://example.com/api/v1/mcp", apiKey: "secret", timeoutMs: 1000, maxRetries: 0 });
}

function jsonResponse(status, payload) {
  return { ok: status >= 200 && status < 300, status, async text() { return JSON.stringify(payload); } };
}

test("delete_hotglue_connection is destructive, not idempotent, and says what to do when it's refused", () => {
  const tool = buildServer()._registeredTools.delete_hotglue_connection;
  assert.deepEqual(tool.annotations, destructiveAnnotations);
  assert.equal(tool.annotations.idempotentHint, false);
  assert.match(tool.description, /support only/);
  assert.match(tool.description, /Not reversible/);
  assert.match(tool.description, /still_read/);
  assert.match(tool.description, /stop/);
  assert.match(tool.description, /write:hotglue_connections/);
  assert.equal(tool.inputSchema.safeParse({ connection_id: "hotglue_5" }).success, false, "confirm_name is required");
  assert.equal(tool.inputSchema.safeParse({ connection_id: "aria_5", confirm_name: "x" }).success, false);
});

test("delete_hotglue_connection posts the hotglue delete_connection command", async () => {
  const tool = buildServer()._registeredTools.delete_hotglue_connection;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: new URL(url), method: init.method, body: JSON.parse(init.body) });
    return jsonResponse(200, { data: { outcome: "removed" }, errors: [] });
  };
  await tool.handler(tool.inputSchema.parse({ account_id: "42", connection_id: "hotglue_95", confirm_name: "Acme Google Ads" }));
  await tool.handler(tool.inputSchema.parse({ account_id: "42", connection_id: 95, confirm_name: "Acme Google Ads", drop_bigquery: true }));
  assert.equal(seen[0].method, "POST");
  assert.equal(seen[0].url.pathname, "/api/v1/mcp/accounts/42/connector_commands/hotglue");
  assert.deepEqual(seen[0].body, { command: "delete_connection", payload: { connection_id: "95", confirm_name: "Acme Google Ads", drop_bigquery: false } });
  assert.deepEqual(seen[1].body.payload, { connection_id: "95", confirm_name: "Acme Google Ads", drop_bigquery: true });
});

test("delete_hotglue_connection passes GN's still_read readers back as an error", async () => {
  const tool = buildServer()._registeredTools.delete_hotglue_connection;
  globalThis.fetch = async () =>
    jsonResponse(409, {
      data: null,
      errors: [{ code: "still_read", message: "1 live reader still reads this connection's datasets", readers: [{ kind: "dataset", id: 7, name: "Acme" }] }],
    });
  const result = await tool.handler(tool.inputSchema.parse({ account_id: "42", connection_id: 95, confirm_name: "x" }));
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /still_read/);
});

test("hotglue_connector_command takes delete_connection with confirm_name and drop_bigquery", async () => {
  assert.ok(HOTGLUE_COMMANDS.includes("delete_connection"));
  const tool = buildServer()._registeredTools.hotglue_connector_command;
  let body;
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(init.body);
    return jsonResponse(200, { data: {}, errors: [] });
  };
  await tool.handler(tool.inputSchema.parse({ account_id: "42", command: "delete_connection", connection_id: "hotglue_95", confirm_name: "A", drop_bigquery: false }));
  assert.deepEqual(body, { command: "delete_connection", payload: { connection_id: "95", confirm_name: "A", drop_bigquery: false } });
});
