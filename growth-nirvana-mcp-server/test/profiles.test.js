import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.js";
import { handleWebRequest } from "../src/http-server.js";
import { clearSupportCache } from "../src/endpoints.js";
import { GENERAL_TOPICS, generalGuide } from "../src/guides.js";
import { getConfig } from "../src/config.js";
import { STAFF_ONLY_TOOLS, SUPPORT_ONLY_GUIDES, stripGuideForProfile } from "../src/profiles.js";

// Every tool the server had before the split (1.17.0). The support server keeps all of them.
const TOOLS_BEFORE_SPLIT = `
add_connector_accounts archive_account aria_connector_command backfill_connection browse_dataset_contexts
cancel_dataset_run cancel_query_execution cancel_report_run cancel_run change_dataset_package_version
create_account create_connection create_dataset create_dataset_bundle_export create_dry_run
create_query_execution create_report_spec create_report_template create_statement_execution
create_transformation_model delete_connection delete_report_spec delete_transformation_model
get_ad_creative_media get_brand_kit get_connection get_connection_history get_connection_schedule
get_connector get_connector_linked_source get_data_transformation get_dataset get_dataset_bundle_export
get_dataset_client_config get_dataset_context get_dataset_package get_dataset_package_upgrade_plan
get_dataset_transformation_model get_dataset_warehouse_field get_dataset_warehouse_table get_dry_run
get_guide get_my_organization get_organization get_package_install get_platform_request
get_published_report get_query_execution get_report_run get_report_spec get_report_template get_run
get_transformation_model get_warehouse_field get_warehouse_table hotglue_connector_command
install_all_paid_pro invite_member kill_connector_job list_account_versions list_connection_runs
list_connection_sources list_connections list_connector_jobs list_connector_linked_source_snapshots
list_connectors list_data_transformations list_dataset_transformation_models list_dataset_versions
list_dataset_warehouse_fields list_dataset_warehouse_tables list_datasets list_members list_model_runs
list_my_accounts list_published_reports list_report_spec_versions list_report_specs list_report_templates
list_transformation_model_versions list_transformation_models list_warehouse_fields list_warehouse_tables
pause_connection platform_request remove_member rename_account restore_account restore_connection
restore_connector_linked_source restore_dataset restore_dataset_package restore_member restore_report_spec
restore_transformation_model resume_connection revert_connection revert_dataset revert_report_spec
revert_transformation_model rollback_dataset_package_version run_connection run_connector_job run_dataset
run_platform_request run_report_spec run_transformation_model search_accounts search_dataset_contexts
search_datasets search_transformation_models search_warehouse_fields search_warehouse_tables
set_connection_accounts set_connection_schedule set_connection_streams set_member_role set_member_switches
set_run_after start_sign_in suggest_dataset_context uninstall_dataset_package update_brand_kit
update_connection_settings update_connector_linked_source update_dataset_context update_report_spec
update_report_template update_transformation_model
`.trim().split(/\s+/);

const STAFF_TOOLS = [
  "hotglue_connector_command",
  "delete_hotglue_connection",
  "add_connector_accounts",
  "get_connector_linked_source",
  "update_connector_linked_source",
  "list_connector_linked_source_snapshots",
  "restore_connector_linked_source",
  "run_connector_job",
  "list_connector_jobs",
  "kill_connector_job",
  "aria_connector_command",
  "search_accounts",
];

function serverFor(profile) {
  return createServer({ baseUrl: "https://example.com/api/v1/mcp", apiKey: "secret", timeoutMs: 1000, maxRetries: 0, profile });
}

function toolsOf(profile) {
  return serverFor(profile)._registeredTools;
}

test("the support server has every tool it had before the split, and the default is support", () => {
  const support = Object.keys(toolsOf("support")).sort();
  for (const name of TOOLS_BEFORE_SPLIT) assert.ok(support.includes(name), `support is missing ${name}`);
  assert.deepEqual(Object.keys(toolsOf(undefined)).sort(), support);
});

test("the client server has no staff-only tools and nothing else is dropped", () => {
  assert.deepEqual(Object.keys(STAFF_ONLY_TOOLS).sort(), [...STAFF_TOOLS].sort());
  const support = Object.keys(toolsOf("support"));
  const client = Object.keys(toolsOf("client"));
  for (const name of STAFF_TOOLS) assert.ok(!client.includes(name), `client has staff tool ${name}`);
  assert.deepEqual(client.sort(), support.filter((name) => !STAFF_TOOLS.includes(name)).sort());
  for (const name of ["list_connection_sources", "create_connection", "start_sign_in", "run_connection", "list_connection_runs", "cancel_run"]) {
    assert.ok(client.includes(name), `client is missing ${name}`);
  }
});

test("every tool on both servers has a title and annotations", () => {
  for (const profile of ["support", "client"]) {
    for (const [name, tool] of Object.entries(toolsOf(profile))) {
      assert.ok(tool.title, `${profile} ${name}: missing title`);
      assert.equal(typeof tool.annotations?.readOnlyHint, "boolean", `${profile} ${name}: missing annotations`);
      assert.equal(typeof tool.annotations?.destructiveHint, "boolean", `${profile} ${name}: missing annotations`);
    }
  }
});

test("nothing the client server says points at a tool or guide it doesn't have", () => {
  const server = serverFor("client");
  const texts = [server.server._instructions, ...Object.values(server._registeredTools).map((tool) => tool.description)];
  for (const topic of GENERAL_TOPICS) {
    const guide = generalGuide(topic, "client");
    if (guide) texts.push(guide.content, guide.description);
  }
  for (const text of texts) {
    for (const name of [...STAFF_TOOLS, ...SUPPORT_ONLY_GUIDES]) {
      assert.ok(!new RegExp(`\\b${name}\\b`).test(text), `client text names ${name}: ${text.slice(0, 160)}`);
    }
    assert.doesNotMatch(text, /<!--/);
  }
  assert.match(server.server._instructions, /list_connection_sources, create_connection, then start_sign_in/);
});

test("support-only guides: listed on support, unknown on the client server", async (t) => {
  const calls = mockMe(t, () => json(404, { data: null, errors: [{ code: "not_found", message: "Not found" }] }));
  for (const topic of SUPPORT_ONLY_GUIDES) {
    assert.ok(generalGuide(topic, "support"), topic);
    assert.equal(generalGuide(topic, "client"), null, topic);
    const result = await serverFor("client")._registeredTools.get_guide.handler({ topic });
    assert.equal(result.isError, true, topic);
    assert.match(result.content[0].text, /unknown_guide/);
  }
  assert.equal(calls.length, 0, "a support-only topic is refused without asking GN for account guides");
  const index = await serverFor("client")._registeredTools.get_guide.handler({ topic: "index", account_id: "self" });
  assert.ok(!index.structuredContent.general.includes("fivetran_to_hotglue"));
  assert.ok(index.structuredContent.general.includes("connections"));
});

test("guide passages: each profile keeps its own and drops the other's", () => {
  const text = "A.<!-- support --> S.<!-- /support --><!-- client --> C.<!-- /client -->\n\n<!-- support -->\n- staff line\n<!-- /support -->\n\nB.";
  assert.equal(stripGuideForProfile(text, "support"), "A. S.\n\n- staff line\n\nB.");
  assert.equal(stripGuideForProfile(text, "client"), "A. C.\n\nB.");
  assert.equal(stripGuideForProfile("no markers\n\n\n", "client"), "no markers\n\n\n");
});

test("MCP_ROOT_PROFILE: /mcp stays the full server until it is set to client", () => {
  assert.equal(getConfig({ MCP_AUTH_MODE: "oauth" }).rootProfile, "full");
  assert.equal(getConfig({ MCP_AUTH_MODE: "oauth", MCP_ROOT_PROFILE: "client" }).rootProfile, "client");
});

// --- HTTP: paths, metadata and the GN support check ---

function httpConfig(overrides = {}) {
  return {
    authMode: "oauth",
    railsBaseUrl: "https://app.growthnirvana.com",
    baseUrl: "https://app.growthnirvana.com/api/v1/mcp",
    publicBaseUrl: "https://mcp.growthnirvana.com",
    resourcePath: "/mcp",
    resourceUrl: "https://mcp.growthnirvana.com/mcp",
    rootProfile: "full",
    timeoutMs: 1000,
    maxRetries: 0,
    ...overrides,
  };
}

function listTools(path, token = "oauth-token") {
  const headers = {
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
    "Mcp-Protocol-Version": "2025-03-26",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return new Request(`https://mcp.growthnirvana.com${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  });
}

function mockMe(t, respond) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  t.after(() => {
    globalThis.fetch = originalFetch;
    clearSupportCache();
  });
  clearSupportCache();
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), authorization: init?.headers?.Authorization });
    return respond(String(url));
  };
  return calls;
}

function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
}

async function toolNames(response) {
  const body = await response.json();
  return body.result.tools.map((tool) => tool.name);
}

test("each MCP path has its own protected resource metadata", async () => {
  const cases = [
    ["/.well-known/oauth-protected-resource", "https://mcp.growthnirvana.com/mcp"],
    ["/.well-known/oauth-protected-resource/mcp", "https://mcp.growthnirvana.com/mcp"],
    ["/.well-known/oauth-protected-resource/support/mcp", "https://mcp.growthnirvana.com/support/mcp"],
    ["/.well-known/oauth-protected-resource/client/mcp", "https://mcp.growthnirvana.com/client/mcp"],
  ];
  for (const [path, resource] of cases) {
    const response = await handleWebRequest(new Request(`https://mcp.growthnirvana.com${path}`), httpConfig());
    assert.equal(response.status, 200, path);
    const body = await response.json();
    assert.equal(body.resource, resource, path);
    assert.deepEqual(body.authorization_servers, ["https://app.growthnirvana.com"]);
    assert.ok(body.scopes_supported.includes("write:aria_connections"), path);
    assert.equal(body.scopes_supported.includes("write:aria_hotglue_sign_in_copy"), !path.endsWith("/client/mcp"), path);
  }
  const unknown = await handleWebRequest(new Request("https://mcp.growthnirvana.com/.well-known/oauth-protected-resource/other/mcp"), httpConfig());
  assert.equal(unknown.status, 404);
});

test("an unauthenticated request is sent to its own path's metadata", async () => {
  for (const path of ["/mcp", "/support/mcp", "/client/mcp"]) {
    const response = await handleWebRequest(listTools(path, null), httpConfig());
    assert.equal(response.status, 401, path);
    const expected = `resource_metadata="https://mcp.growthnirvana.com/.well-known/oauth-protected-resource${path}"`;
    assert.ok(response.headers.get("www-authenticate").includes(expected), path);
  }
});

test("/mcp keeps every tool and never asks GN who the user is", async (t) => {
  const calls = mockMe(t, () => json(200, { data: { gn_support: false } }));
  const response = await handleWebRequest(listTools("/mcp"), httpConfig());
  assert.equal(response.status, 200);
  const names = await toolNames(response);
  for (const name of TOOLS_BEFORE_SPLIT) assert.ok(names.includes(name), name);
  assert.equal(calls.length, 0);
});

test("/client/mcp lists the client tools without a GN support check", async (t) => {
  const calls = mockMe(t, () => json(200, { data: { gn_support: false } }));
  const response = await handleWebRequest(listTools("/client/mcp"), httpConfig());
  assert.equal(response.status, 200);
  const names = await toolNames(response);
  for (const name of STAFF_TOOLS) assert.ok(!names.includes(name), name);
  assert.ok(names.includes("create_connection"));
  assert.equal(calls.length, 0);
});

test("MCP_ROOT_PROFILE=client makes /mcp the client server", async () => {
  const response = await handleWebRequest(listTools("/mcp"), httpConfig({ rootProfile: "client" }));
  const names = await toolNames(response);
  assert.ok(!names.includes("hotglue_connector_command"));
  assert.ok(names.includes("create_connection"));
});

test("/support/mcp serves every tool to GN support, checked with GN's /me", async (t) => {
  const calls = mockMe(t, () => json(200, { data: { id: 1, email: "staff@example.com", gn_support: true, accounts: [] } }));
  const response = await handleWebRequest(listTools("/support/mcp", "staff-token"), httpConfig());
  assert.equal(response.status, 200);
  const names = await toolNames(response);
  for (const name of TOOLS_BEFORE_SPLIT) assert.ok(names.includes(name), name);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://app.growthnirvana.com/api/v1/mcp/me");
  assert.equal(calls[0].authorization, "Bearer staff-token");

  // A yes is kept briefly: the next request doesn't ask GN again.
  const again = await handleWebRequest(listTools("/support/mcp", "staff-token"), httpConfig());
  assert.equal(again.status, 200);
  assert.equal(calls.length, 1);
});

test("/support/mcp refuses anyone who isn't GN support", async (t) => {
  mockMe(t, () => json(200, { data: { id: 2, email: "client@example.com", gn_support: false, accounts: [] } }));
  const response = await handleWebRequest(listTools("/support/mcp", "client-token"), httpConfig());
  assert.equal(response.status, 403);
  const body = await response.json();
  assert.equal(body.error, "gn_support_only");
  assert.match(body.message, /https:\/\/mcp\.growthnirvana\.com\/mcp/);
});

test("/support/mcp: a token GN rejects is a 401 so the client signs in again", async (t) => {
  mockMe(t, () => json(401, { data: null, errors: [{ code: "invalid_token", message: "expired" }] }));
  const response = await handleWebRequest(listTools("/support/mcp", "expired"), httpConfig());
  assert.equal(response.status, 401);
  assert.match(response.headers.get("www-authenticate"), /error="invalid_token"/);
  assert.match(response.headers.get("www-authenticate"), /oauth-protected-resource\/support\/mcp/);
});

test("/support/mcp: a no is never cached, and GN being down is a 503, not a yes", async (t) => {
  let support = false;
  let down = false;
  const calls = mockMe(t, () => (down ? json(503, {}) : json(200, { data: { gn_support: support } })));
  assert.equal((await handleWebRequest(listTools("/support/mcp", "t1"), httpConfig())).status, 403);
  support = true;
  assert.equal((await handleWebRequest(listTools("/support/mcp", "t1"), httpConfig())).status, 200);
  assert.equal(calls.length, 2);
  down = true;
  assert.equal((await handleWebRequest(listTools("/support/mcp", "t2"), httpConfig())).status, 503);
});
