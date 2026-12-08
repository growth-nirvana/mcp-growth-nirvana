import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.js";
import { USAGE_TOOLS } from "../src/usage-tools.js";
import { MCP_SCOPES } from "../src/oauth.js";
import { readAnnotations, writeAnnotations, writeIdempotentAnnotations } from "../src/tool-common.js";

function buildServer() {
  return createServer({ baseUrl: "https://example.com/api/v1/mcp", apiKey: "secret", timeoutMs: 1000, maxRetries: 0 });
}

function jsonResponse(status, payload) {
  return { ok: status >= 200 && status < 300, status, async text() { return JSON.stringify(payload); } };
}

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

const EXPECTED = {
  get_usage_map: readAnnotations,
  list_unused_models: readAnnotations,
  get_model_usage: readAnnotations,
  list_connection_usage: readAnnotations,
  set_keep: writeIdempotentAnnotations,
  pause_usage_items: writeAnnotations,
  refresh_usage: writeIdempotentAnnotations,
};

test("usage map tools are registered with titles, scopes and annotation sets", () => {
  const tools = buildServer()._registeredTools;
  assert.deepEqual(USAGE_TOOLS.map((t) => t.name).sort(), Object.keys(EXPECTED).sort());
  for (const [name, annotations] of Object.entries(EXPECTED)) {
    assert.ok(tools[name], `${name} registered`);
    assert.ok(tools[name].title.length > 0, `${name} title`);
    assert.deepEqual(tools[name].annotations, annotations, `${name} annotations`);
    assert.ok(tools[name].description.length < 500, `${name}: description stays short`);
    assert.match(tools[name].description, /Scope: (read|write):usage/, `${name} names its scope`);
  }
});

test("the OAuth scopes include read:usage and write:usage", () => {
  for (const scope of ["read:usage", "write:usage"]) assert.ok(MCP_SCOPES.includes(scope), scope);
});

test("ids must be numeric", () => {
  const tools = buildServer()._registeredTools;
  assert.equal(tools.get_model_usage.inputSchema.safeParse({ id: "5/../x" }).success, false);
  assert.equal(tools.pause_usage_items.inputSchema.safeParse({ items: [{ kind: "table", id: 1 }] }).success, false);
});

const U = "/api/v1/mcp/accounts/663/usage";

test("usage map tools map to GN's usage routes with the keys GN reads", async () => {
  for (const [name, args, method, path, body, params] of [
    ["get_usage_map", { account_id: 663 }, "GET", U],
    ["list_unused_models", { account_id: "663", status: "used,upstream", per_page: 100 }, "GET", `${U}/models`, undefined, { status: "used,upstream", per_page: "100" }],
    ["get_model_usage", { account_id: "663", id: 135026 }, "GET", `${U}/models/135026`],
    ["list_connection_usage", { account_id: "663", include_tables: true }, "GET", `${U}/connections`, undefined, { include_tables: "true" }],
    ["set_keep", { account_id: "663", data_transformation_id: "135026" }, "POST", `${U}/keeps`, { data_transformation_id: 135026, keep: true }],
    [
      "pause_usage_items",
      { account_id: "663", items: [{ kind: "model", id: "7" }], unpause_ids: [3] },
      "POST",
      `${U}/pauses`,
      { items: [{ kind: "model", id: 7 }], unpause_ids: [3] },
    ],
    ["refresh_usage", { account_id: "663" }, "POST", `${U}/refresh`, {}],
  ]) {
    const seen = await call(name, args);
    assert.equal(seen.method, method, name);
    assert.equal(seen.url.pathname, path, name);
    if (body !== undefined) assert.deepEqual(seen.body, body, name);
    for (const [key, value] of Object.entries(params ?? {})) assert.equal(seen.url.searchParams.get(key), value, `${name} ${key}`);
  }
});
