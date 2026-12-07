import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.js";
import { ORGANIZATION_TOOLS } from "../src/organization-tools.js";
import { MEMBER_TOOLS } from "../src/member-tools.js";
import { MCP_SCOPES } from "../src/oauth.js";
import { destructiveAnnotations, readAnnotations, writeAnnotations, writeIdempotentAnnotations } from "../src/tool-common.js";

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
  get_my_organization: readAnnotations,
  get_organization: readAnnotations,
  create_account: writeAnnotations,
  rename_account: writeIdempotentAnnotations,
  archive_account: destructiveAnnotations,
  list_members: readAnnotations,
  invite_member: writeAnnotations,
  set_member_role: writeIdempotentAnnotations,
  set_member_switches: writeIdempotentAnnotations,
  remove_member: destructiveAnnotations,
  restore_member: writeIdempotentAnnotations,
};

test("organization and member tools are registered with titles, scopes and annotation sets", () => {
  const tools = buildServer()._registeredTools;
  assert.deepEqual([...ORGANIZATION_TOOLS, ...MEMBER_TOOLS].map((tool) => tool.name).sort(), Object.keys(EXPECTED).sort());
  for (const [name, annotations] of Object.entries(EXPECTED)) {
    assert.ok(tools[name], `${name} registered`);
    assert.ok(tools[name].title.length > 0, `${name} title`);
    assert.deepEqual(tools[name].annotations, annotations, `${name} annotations`);
    assert.ok(tools[name].description.length < 500, `${name}: description stays short`);
    assert.match(tools[name].description, /Scope: /, `${name} names its scope`);
  }
  assert.match(tools.archive_account.description, /restore_account/);
  assert.match(tools.archive_account.description, /30 days/);
  assert.match(tools.remove_member.description, /restore_member/);
});

test("the OAuth scopes include read:accounts, read:mcp_users and write:members", () => {
  for (const scope of ["read:accounts", "write:accounts", "read:mcp_users", "write:members"]) assert.ok(MCP_SCOPES.includes(scope), scope);
});

test("organization routes take no account_id; account routes need a real one", () => {
  const tools = buildServer()._registeredTools;
  for (const name of ["get_my_organization", "get_organization", "create_account"]) {
    assert.ok(!("account_id" in tools[name].inputSchema.shape), name);
  }
  assert.equal(tools.archive_account.inputSchema.safeParse({ account_id: "self", confirm_name: "x" }).success, false);
  assert.equal(tools.create_account.inputSchema.safeParse({ organization_id: 3, name: "x", gcp_dataset_location: "ASIA" }).success, false);
  assert.equal(tools.invite_member.inputSchema.safeParse({ email: "a@b.co", role: "owner" }).success, false);
  assert.equal(tools.remove_member.inputSchema.safeParse({ member_id: "5/../x" }).success, false);
});

const M = "/api/v1/mcp/accounts/42/members";

test("organization and member tools map to their GN routes", async () => {
  for (const [name, args, method, path, body, params] of [
    ["get_my_organization", {}, "GET", "/api/v1/mcp/organizations/current"],
    ["get_organization", { organization_id: 3 }, "GET", "/api/v1/mcp/organizations/3"],
    [
      "create_account",
      { organization_id: "3", name: "Acme East", gcp_dataset_location: "EU" },
      "POST",
      "/api/v1/mcp/organizations/3/accounts",
      { name: "Acme East", gcp_dataset_location: "EU" },
    ],
    ["rename_account", { account_id: "42", name: "Acme West" }, "PATCH", "/api/v1/mcp/accounts/42", { name: "Acme West" }],
    ["archive_account", { account_id: 42, confirm_name: "Acme West" }, "POST", "/api/v1/mcp/accounts/42/archive", { confirm_name: "Acme West" }],
    ["list_members", { account_id: "42", include_removed: true }, "GET", M, undefined, { includeRemoved: "true" }],
    [
      "invite_member",
      { account_id: "42", email: "pat@acme.com", role: "manager", switches: { packages: false } },
      "POST",
      M,
      { email: "pat@acme.com", role: "manager", switches: { packages: false } },
    ],
    ["set_member_role", { account_id: "42", member_id: 7, role: "contributor" }, "PATCH", `${M}/7/role`, { role: "contributor" }],
    [
      "set_member_switches",
      { account_id: "42", member_id: "7", switches: { connections: true, transformations: null } },
      "PATCH",
      `${M}/7/switches`,
      { switches: { connections: true, transformations: null } },
    ],
    ["remove_member", { account_id: "42", member_id: 7 }, "DELETE", `${M}/7`],
    ["restore_member", { account_id: "42", member_id: 7 }, "POST", `${M}/7/restore`, {}],
  ]) {
    const seen = await call(name, args);
    assert.equal(seen.method, method, name);
    assert.equal(seen.url.pathname, path, name);
    assert.deepEqual(seen.body, body, `${name} body`);
    for (const [key, value] of Object.entries(params ?? {})) assert.equal(seen.url.searchParams.get(key), value, `${name} ${key}`);
  }
});

test("get_guide team covers roles, switches and members; undo covers accounts and members", async () => {
  const server = buildServer();
  const team = (await server._registeredTools.get_guide.handler({ topic: "team" })).content[0].text;
  for (const word of ["report_viewer", "switches", "invite_member", "remove_member", "restore_member", "set_member_switches"]) {
    assert.ok(team.includes(word), `team names ${word}`);
  }
  const undo = (await server._registeredTools.get_guide.handler({ topic: "undo" })).content[0].text;
  for (const name of ["archive_account", "restore_account", "remove_member", "restore_member"]) assert.ok(undo.includes(name), `undo names ${name}`);
});
