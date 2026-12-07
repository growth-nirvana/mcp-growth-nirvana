import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.js";
import { RUN_TOOLS } from "../src/run-tools.js";
import { MCP_SCOPES } from "../src/oauth.js";
import { destructiveIdempotentAnnotations, readAnnotations, writeAnnotations } from "../src/tool-common.js";

function buildServer() {
  return createServer({ baseUrl: "https://example.com/api/v1/mcp", apiKey: "secret", timeoutMs: 1000, maxRetries: 0 });
}

function jsonResponse(status, payload) {
  return { ok: status >= 200 && status < 300, status, async text() { return JSON.stringify(payload); } };
}

async function call(name, args, status = 200) {
  const tool = buildServer()._registeredTools[name];
  const parsed = tool.inputSchema.parse(args);
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: new URL(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    return jsonResponse(status, { data: { code: "queued" }, errors: [] });
  };
  const result = await tool.handler(parsed);
  assert.equal(result.isError, undefined, `${name}: ${result.content?.[0]?.text}`);
  assert.equal(seen.length, 1);
  return seen[0];
}

const EXPECTED = {
  run_dataset: writeAnnotations,
  run_transformation_model: writeAnnotations,
  get_run: readAnnotations,
  list_model_runs: readAnnotations,
  cancel_dataset_run: destructiveIdempotentAnnotations,
};

test("run tools are registered with titles, scopes and annotation sets", () => {
  const tools = buildServer()._registeredTools;
  assert.deepEqual(RUN_TOOLS.map((tool) => tool.name).sort(), Object.keys(EXPECTED).sort());
  for (const [name, annotations] of Object.entries(EXPECTED)) {
    assert.deepEqual(tools[name].annotations, annotations, name);
    assert.ok(tools[name].title.length > 0, name);
    assert.match(tools[name].description, /Scope: /, name);
    assert.ok(tools[name].description.length < 500, name);
  }
});

test("the OAuth scopes include run:data_transformation_executions and read:data_transformations", () => {
  assert.ok(MCP_SCOPES.includes("run:data_transformation_executions"));
  assert.ok(MCP_SCOPES.includes("read:data_transformations"));
});

const A = "/api/v1/mcp/accounts/42";

test("run tools map to their GN routes", async () => {
  for (const [name, args, method, path, body, params, status] of [
    ["run_dataset", { dataset_id: 9 }, "POST", `${A}/datasets/9/executions`, {}, undefined, 202],
    ["run_dataset", { dataset_id: "9", force: true, run_dependencies: false }, "POST", `${A}/datasets/9/executions`, { force: true, run_dependencies: false }, undefined, 202],
    ["run_transformation_model", { data_transformation_id: 31, run_dependencies: true }, "POST", `${A}/data_transformations/31/executions`, { run_dependencies: true }, undefined, 202],
    ["get_run", { run_id: 501 }, "GET", `${A}/data_transformation_executions/501`],
    ["list_model_runs", { data_transformation_id: 31, per_page: 5 }, "GET", `${A}/data_transformations/31/executions`, undefined, { per_page: "5" }],
    ["cancel_dataset_run", { dataset_id: 9 }, "POST", `${A}/datasets/9/executions/cancel`, {}],
  ]) {
    const seen = await call(name, { account_id: "42", ...args }, status);
    assert.equal(seen.method, method, name);
    assert.equal(seen.url.pathname, path, name);
    assert.deepEqual(seen.body, body, `${name} body`);
    for (const [key, value] of Object.entries(params ?? {})) assert.equal(seen.url.searchParams.get(key), value);
  }
});

test("ids must be numbers", () => {
  const schema = buildServer()._registeredTools.get_run.inputSchema;
  assert.equal(schema.safeParse({ run_id: "5/../x" }).success, false);
});

test("the guides cover running and verifying", async () => {
  const get = async (topic) => (await buildServer()._registeredTools.get_guide.handler({ topic })).content[0].text;
  const authoring = await get("transform_authoring");
  for (const name of ["run_transformation_model", "run_dataset", "get_run", "list_model_runs", "cancel_dataset_run"]) assert.ok(authoring.includes(name), name);
  assert.match(await get("connections"), /Verify after a repoint/);
});
