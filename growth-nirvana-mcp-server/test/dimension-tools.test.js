import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.js";
import { DIMENSION_TOOLS } from "../src/dimension-tools.js";
import { MCP_SCOPES } from "../src/oauth.js";

function buildServer() {
  return createServer({ baseUrl: "https://example.com/api/v1/mcp", apiKey: "secret", timeoutMs: 1000, maxRetries: 0 });
}

async function call(name, args) {
  const tool = buildServer()._registeredTools[name];
  const parsed = tool.inputSchema.parse(args);
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: new URL(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    return { ok: true, status: 200, async text() { return JSON.stringify({ data: { ok: true }, errors: [] }); } };
  };
  const result = await tool.handler(parsed);
  assert.equal(result.isError, undefined, `${name}: ${result.content?.[0]?.text}`);
  assert.equal(seen.length, 1, `${name}: one request`);
  return seen[0];
}

const A = "/api/v1/mcp/accounts/42";
const rules = { rules: [{ value: "LSE DA", contains: ["lse da", "lse-da"] }], defaultValue: "Other" };

test("custom dimension tools are registered with titles and the transformation scopes", () => {
  const tools = buildServer()._registeredTools;
  for (const spec of DIMENSION_TOOLS) {
    assert.ok(tools[spec.name], `${spec.name} is registered`);
    assert.ok(spec.title, `${spec.name} has a title`);
    const scope = spec.description.match(/Scope: ([\w:]+)/)?.[1];
    assert.ok(["read:transformation_models", "write:transformation_models"].includes(scope), `${spec.name} scope`);
    assert.ok(MCP_SCOPES.includes(scope), `${spec.name}: ${scope} is an MCP scope`);
  }
});

test("custom dimension tools map to their GN routes", async () => {
  for (const [name, args, method, path, body, params] of [
    ["list_custom_dimensions", { deleted: true }, "GET", `${A}/custom_dimensions`, undefined, { deleted: "true" }],
    ["get_custom_dimension", { custom_dimension_id: "cdim_7" }, "GET", `${A}/custom_dimensions/cdim_7`],
    ["create_custom_dimension", { name: "ca", label: "CA", source: { warehouseTableId: 5, column: "campaign_name" }, definition: rules }, "POST", `${A}/custom_dimensions`,
      { customDimension: { name: "ca", label: "CA", source: { warehouseTableId: 5, column: "campaign_name" }, definition: rules } }],
    ["update_custom_dimension", { custom_dimension_id: "cdim_7", definition: rules }, "PATCH", `${A}/custom_dimensions/cdim_7`, { customDimension: { definition: rules } }],
    ["preview_custom_dimension", { custom_dimension_id: "cdim_7", values: ["IMP | LSE | DA"] }, "POST", `${A}/custom_dimensions/cdim_7/preview`, { values: ["IMP | LSE | DA"] }],
    ["publish_custom_dimension", { custom_dimension_id: "cdim_7", note: "first", rebuild: false }, "POST", `${A}/custom_dimensions/cdim_7/publish`, { note: "first", rebuild: false }],
    ["list_custom_dimension_versions", { custom_dimension_id: "cdim_7", per_page: 5 }, "GET", `${A}/custom_dimensions/cdim_7/versions`, undefined, { per_page: "5" }],
    ["revert_custom_dimension", { custom_dimension_id: "cdim_7", version_id: "301" }, "POST", `${A}/custom_dimensions/cdim_7/revert`, { versionId: 301 }],
    ["delete_custom_dimension", { custom_dimension_id: "cdim_7" }, "DELETE", `${A}/custom_dimensions/cdim_7`],
    ["restore_custom_dimension", { custom_dimension_id: "cdim_7" }, "POST", `${A}/custom_dimensions/cdim_7/restore`, {}],
  ]) {
    const seen = await call(name, { account_id: "42", ...args });
    assert.equal(seen.method, method, name);
    assert.equal(seen.url.pathname, path, name);
    assert.deepEqual(seen.body, body, `${name} body`);
    for (const [key, value] of Object.entries(params ?? {})) assert.equal(seen.url.searchParams.get(key), value, `${name} ${key}`);
  }
});

test("dimension ids and names can't change the path or the function", () => {
  const tools = buildServer()._registeredTools;
  assert.equal(tools.get_custom_dimension.inputSchema.safeParse({ custom_dimension_id: "cdim_7/../x" }).success, false);
  assert.equal(tools.create_custom_dimension.inputSchema.safeParse({ name: "Bad Name" }).success, false);
  assert.equal(tools.create_custom_dimension.inputSchema.safeParse({ name: "ca" }).success, true);
});

test("guides send model authors to custom dimensions and list their undo tools", async () => {
  const tools = buildServer()._registeredTools;
  const authoring = (await tools.get_guide.handler({ topic: "transform_authoring" })).content[0].text;
  assert.ok(authoring.includes("{{ dimensions.<name> }}(column)"));
  const undo = (await tools.get_guide.handler({ topic: "undo" })).content[0].text;
  assert.ok(undo.includes("revert_custom_dimension") && undo.includes("restore_custom_dimension"));
});
