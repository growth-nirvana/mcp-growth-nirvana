import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.js";
import { RESTORE_TOOLS } from "../src/restore-tools.js";
import { MCP_SCOPES } from "../src/oauth.js";
import { destructiveAnnotations, readAnnotations, writeIdempotentAnnotations } from "../src/tool-common.js";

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
  list_report_spec_versions: readAnnotations,
  revert_report_spec: writeIdempotentAnnotations,
  delete_report_spec: destructiveAnnotations,
  restore_report_spec: writeIdempotentAnnotations,
  list_dataset_versions: readAnnotations,
  revert_dataset: writeIdempotentAnnotations,
  restore_dataset: writeIdempotentAnnotations,
  list_account_versions: readAnnotations,
  restore_account: writeIdempotentAnnotations,
};

test("undo tools are registered with titles, scopes and annotation sets", () => {
  const tools = buildServer()._registeredTools;
  assert.deepEqual(RESTORE_TOOLS.map((tool) => tool.name).sort(), Object.keys(EXPECTED).sort());
  for (const [name, annotations] of Object.entries(EXPECTED)) {
    assert.ok(tools[name], `${name} registered`);
    assert.ok(tools[name].title.length > 0, `${name} title`);
    assert.deepEqual(tools[name].annotations, annotations, `${name} annotations`);
    assert.ok(tools[name].description.length < 500, `${name}: description stays short`);
    assert.match(tools[name].description, /Scope: /, `${name} names its scope`);
  }
  assert.match(tools.restore_account.description, /30 days of archive_account/);
  assert.match(tools.restore_account.description, /organization's owners and admins/);
  assert.match(tools.delete_report_spec.description, /cancelled/);
  assert.match(tools.delete_report_spec.description, /restore_report_spec/);
});

test("the OAuth scopes include read:activity and write:accounts", () => {
  assert.ok(MCP_SCOPES.includes("read:activity"));
  assert.ok(MCP_SCOPES.includes("write:accounts"));
});

test("the account tools need an explicit numeric account id", () => {
  const schema = buildServer()._registeredTools.restore_account.inputSchema;
  assert.equal(schema.safeParse({}).success, false);
  assert.equal(schema.safeParse({ account_id: "self" }).success, false);
  assert.equal(schema.safeParse({ account_id: "42" }).success, true);
});

test("report spec ids can't change the path", () => {
  const schema = buildServer()._registeredTools.delete_report_spec.inputSchema;
  assert.equal(schema.safeParse({ report_spec_id: "rspec_12" }).success, true);
  assert.equal(schema.safeParse({ report_spec_id: "rspec_12/../x" }).success, false);
});

const A = "/api/v1/mcp/accounts/42";

test("undo tools map to their GN routes", async () => {
  for (const [name, args, method, path, body, params] of [
    ["list_report_spec_versions", { report_spec_id: "rspec_12", per_page: 10 }, "GET", `${A}/report_specs/rspec_12/versions`, undefined, { per_page: "10" }],
    ["revert_report_spec", { report_spec_id: "rspec_12", version_id: "301" }, "POST", `${A}/report_specs/rspec_12/revert`, { versionId: 301 }],
    ["delete_report_spec", { report_spec_id: "rspec_12" }, "DELETE", `${A}/report_specs/rspec_12`],
    ["restore_report_spec", { report_spec_id: "rspec_12" }, "POST", `${A}/report_specs/rspec_12/restore`, {}],
    ["list_dataset_versions", { dataset_id: 9, page: 2 }, "GET", `${A}/datasets/9/versions`, undefined, { page: "2" }],
    ["revert_dataset", { dataset_id: 9, version_id: 55 }, "POST", `${A}/datasets/9/revert`, { versionId: 55 }],
    ["restore_dataset", { dataset_id: "9" }, "POST", `${A}/datasets/9/restore`, {}],
    ["list_account_versions", {}, "GET", `${A}/versions`],
    ["restore_account", {}, "POST", `${A}/restore`, {}],
  ]) {
    const seen = await call(name, { account_id: "42", ...args });
    assert.equal(seen.method, method, name);
    assert.equal(seen.url.pathname, path, name);
    assert.deepEqual(seen.body, body, `${name} body`);
    for (const [key, value] of Object.entries(params ?? {})) assert.equal(seen.url.searchParams.get(key), value, `${name} ${key}`);
  }
});

test("list_report_specs and list_datasets list deleted ones with deleted: true", async () => {
  const specs = await call("list_report_specs", { account_id: "42", deleted: true });
  assert.equal(specs.url.pathname, `${A}/report_specs`);
  assert.equal(specs.url.searchParams.get("deleted"), "true");
  const datasets = await call("list_datasets", { account_id: "42", deleted: true });
  assert.equal(datasets.url.pathname, `${A}/datasets`);
  assert.equal(datasets.url.searchParams.get("deleted"), "true");
});

test("get_guide undo covers every restore and revert tool", async () => {
  const result = await buildServer()._registeredTools.get_guide.handler({ topic: "restore" });
  const text = result.content[0].text;
  for (const name of [
    "revert_connection",
    "restore_connection",
    "revert_transformation_model",
    "restore_transformation_model",
    "rollback_dataset_package_version",
    "restore_dataset_package",
    "revert_report_spec",
    "restore_report_spec",
    "revert_dataset",
    "restore_dataset",
    "restore_account",
    "restore_connector_linked_source",
  ]) {
    assert.ok(text.includes(name), `undo guide names ${name}`);
    assert.ok(buildServer()._registeredTools[name], `${name} is a tool`);
  }
});
