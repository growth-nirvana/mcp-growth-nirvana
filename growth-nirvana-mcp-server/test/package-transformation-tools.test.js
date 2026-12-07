import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.js";
import { PACKAGE_TOOLS } from "../src/package-tools.js";
import { TRANSFORMATION_TOOLS } from "../src/transformation-tools.js";
import { MCP_SCOPES } from "../src/oauth.js";
import {
  destructiveAnnotations,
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
      return payload === undefined ? "" : JSON.stringify(payload);
    },
  };
}

async function call(name, args, { status = 200, payload = { data: { ok: true }, errors: [] } } = {}) {
  const tool = buildServer()._registeredTools[name];
  const parsed = tool.inputSchema.parse(args);
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: new URL(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    return jsonResponse(status, payload);
  };
  const result = await tool.handler(parsed);
  assert.equal(result.isError, undefined, `${name}: ${result.content?.[0]?.text}`);
  assert.equal(seen.length, 1, `${name}: one request`);
  return seen[0];
}

const EXPECTED = {
  get_dataset_package: readAnnotations,
  get_dataset_package_upgrade_plan: readAnnotations,
  change_dataset_package_version: destructiveAnnotations,
  rollback_dataset_package_version: destructiveAnnotations,
  uninstall_dataset_package: destructiveAnnotations,
  restore_dataset_package: writeIdempotentAnnotations,
  create_transformation_model: writeAnnotations,
  update_transformation_model: writeIdempotentAnnotations,
  delete_transformation_model: destructiveAnnotations,
  list_transformation_model_versions: readAnnotations,
  revert_transformation_model: writeIdempotentAnnotations,
  restore_transformation_model: writeIdempotentAnnotations,
};

test("package and transformation tools are registered with titles, scopes and annotation sets", () => {
  const tools = buildServer()._registeredTools;
  assert.deepEqual(
    [...PACKAGE_TOOLS, ...TRANSFORMATION_TOOLS].map((tool) => tool.name).sort(),
    Object.keys(EXPECTED).sort(),
  );
  for (const [name, annotations] of Object.entries(EXPECTED)) {
    assert.ok(tools[name], `${name} registered`);
    assert.ok(tools[name].title.length > 0, `${name} title`);
    assert.deepEqual(tools[name].annotations, annotations, `${name} annotations`);
    assert.ok(tools[name].description.length < 500, `${name}: description stays short`);
    assert.match(tools[name].description, /Scope: /, `${name} names its scope`);
  }
});

test("the version change tells Claude to read the upgrade plan and handle conflicts", () => {
  const { description } = buildServer()._registeredTools.change_dataset_package_version;
  assert.match(description, /get_dataset_package_upgrade_plan first/);
  assert.match(description, /config_conflicts/);
  assert.match(description, /overwriting edits/);
});

test("the OAuth scopes include write:transformation_models", () => {
  assert.ok(MCP_SCOPES.includes("write:transformation_models"));
});

test("ids must be numbers", () => {
  const schema = buildServer()._registeredTools.get_dataset_package.inputSchema;
  assert.equal(schema.safeParse({ dataset_id: "12" }).success, true);
  assert.equal(schema.safeParse({ dataset_id: "12/../x" }).success, false);
});

const DS = "/api/v1/mcp/accounts/42/datasets/12";

test("package tools map to the dataset package routes", async () => {
  for (const [name, args, method, path, body, params] of [
    ["get_dataset_package", {}, "GET", `${DS}/package`],
    ["get_dataset_package_upgrade_plan", { package_version_id: 88 }, "GET", `${DS}/package/upgrade_plan`, undefined, { packageVersionId: "88" }],
    ["get_dataset_package_upgrade_plan", { rollback: true }, "GET", `${DS}/package/upgrade_plan`, undefined, { rollback: "true" }],
    ["change_dataset_package_version", { package_version_id: "88" }, "POST", `${DS}/package/version`, { packageVersionId: 88 }],
    [
      "change_dataset_package_version",
      { package_version_id: 88, configuration: "a: 1\n" },
      "POST",
      `${DS}/package/version`,
      { packageVersionId: 88, configuration: "a: 1\n" },
    ],
    ["rollback_dataset_package_version", {}, "POST", `${DS}/package/rollback`, {}],
    ["uninstall_dataset_package", {}, "DELETE", `${DS}/package`],
    ["restore_dataset_package", {}, "POST", `${DS}/package/restore`, {}],
  ]) {
    const seen = await call(name, { account_id: "42", dataset_id: 12, ...args });
    assert.equal(seen.method, method, name);
    assert.equal(seen.url.pathname, path, name);
    assert.deepEqual(seen.body, body, `${name} body`);
    for (const [key, value] of Object.entries(params ?? {})) assert.equal(seen.url.searchParams.get(key), value, `${name} ${key}`);
  }
});

const TM = `${DS}/transformation_models`;

test("transformation tools map to the dataset transformation_models routes", async () => {
  for (const [name, args, method, path, body, params] of [
    [
      "create_transformation_model",
      { name: "spend_by_day", query: "select 1", description: "Spend", folder_id: 3 },
      "POST",
      TM,
      { data_transformation: { name: "spend_by_day", query: "select 1", description: "Spend" }, transformation_model: { folder_id: 3 } },
    ],
    [
      "update_transformation_model",
      { transformation_model_id: 5, query: "select 2", active: false },
      "PATCH",
      `${TM}/5`,
      { data_transformation: { query: "select 2", active: false } },
    ],
    ["update_transformation_model", { transformation_model_id: 5, folder_id: "4" }, "PATCH", `${TM}/5`, { data_transformation: {}, transformation_model: { folder_id: 4 } }],
    ["list_transformation_model_versions", { transformation_model_id: 5, include_state: true }, "GET", `${TM}/5/versions`, undefined, { include_state: "true" }],
    ["revert_transformation_model", { transformation_model_id: 5, version_id: "77" }, "POST", `${TM}/5/revert`, { version_id: 77 }],
    ["restore_transformation_model", { transformation_model_id: 5 }, "POST", `${TM}/5/restore`, {}],
  ]) {
    const seen = await call(name, { account_id: "42", dataset_id: 12, ...args });
    assert.equal(seen.method, method, name);
    assert.equal(seen.url.pathname, path, name);
    assert.deepEqual(seen.body, body, `${name} body`);
    for (const [key, value] of Object.entries(params ?? {})) assert.equal(seen.url.searchParams.get(key), value, `${name} ${key}`);
  }
});

test("create_transformation_model needs a name and SQL", () => {
  const schema = buildServer()._registeredTools.create_transformation_model.inputSchema;
  assert.equal(schema.safeParse({ dataset_id: 12, name: "x" }).success, false);
  assert.equal(schema.safeParse({ dataset_id: 12, query: "select 1" }).success, false);
});

test("delete_transformation_model sends DELETE and takes GN's empty 204", async () => {
  const seen = await call(
    "delete_transformation_model",
    { account_id: "42", dataset_id: 12, transformation_model_id: 5 },
    { status: 204, payload: undefined },
  );
  assert.equal(seen.method, "DELETE");
  assert.equal(seen.url.pathname, `${TM}/5`);
});

test("list_dataset_transformation_models lists deleted models with deleted: true", async () => {
  const seen = await call("list_dataset_transformation_models", { account_id: "42", dataset_id: 12, deleted: true });
  assert.equal(seen.url.pathname, TM);
  assert.equal(seen.url.searchParams.get("deleted"), "true");
});
