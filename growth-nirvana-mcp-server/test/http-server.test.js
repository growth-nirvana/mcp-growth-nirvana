import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { handleWebRequest } from "../src/http-server.js";

function buildConfig() {
  return {
    authMode: "oauth",
    apiKey: undefined,
    oauthBearerToken: undefined,
    railsBaseUrl: "https://app.growthnirvana.com",
    baseUrl: "https://app.growthnirvana.com/api/v1/mcp",
    publicBaseUrl: "https://mcp.growthnirvana.com",
    resourcePath: "/mcp",
    resourceUrl: "https://mcp.growthnirvana.com/mcp",
    timeoutMs: 1000,
    maxRetries: 0,
  };
}

function mcpRequest(path, { authorization, body } = {}) {
  const headers = {
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
    "Mcp-Protocol-Version": "2025-03-26",
  };
  if (authorization) headers.Authorization = authorization;

  return new Request(`https://mcp.growthnirvana.com${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(
      body || {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
      },
    ),
  });
}

test("unauthenticated mcp request returns OAuth protected resource challenge", async () => {
  const response = await handleWebRequest(mcpRequest("/mcp"), buildConfig());

  assert.equal(response.status, 401);
  assert.match(
    response.headers.get("www-authenticate"),
    /resource_metadata="https:\/\/mcp\.growthnirvana\.com\/\.well-known\/oauth-protected-resource\/mcp"/,
  );
});

test("protected resource metadata is served from both well-known paths", async () => {
  for (const path of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
  ]) {
    const response = await handleWebRequest(
      new Request(`https://mcp.growthnirvana.com${path}`),
      buildConfig(),
    );
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.resource, "https://mcp.growthnirvana.com/mcp");
    assert.deepEqual(body.authorization_servers, ["https://app.growthnirvana.com"]);
    assert.ok(body.scopes_supported.includes("read:datasets"));
    assert.ok(body.scopes_supported.includes("run:query_executions"));
    assert.ok(body.scopes_supported.includes("run:sql_statements"));
    assert.ok(body.scopes_supported.includes("read:report_specs"));
    assert.ok(body.scopes_supported.includes("write:report_templates"));
    assert.ok(body.scopes_supported.includes("run:reports"));
    assert.ok(body.scopes_supported.includes("write:brand_kits"));
    assert.ok(body.scopes_supported.includes("read:aria_connections"));
    assert.ok(body.scopes_supported.includes("write:aria_connections"));
    assert.ok(body.scopes_supported.includes("write:datasets"));
  }
});

test("authenticated mcp request reaches Streamable HTTP transport", async () => {
  const response = await handleWebRequest(
    mcpRequest("/mcp", { authorization: "Bearer oauth-token" }),
    buildConfig(),
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.jsonrpc, "2.0");
  assert.equal(body.id, 1);
  assert.equal(body.result.serverInfo.name, "growth-nirvana-rails-mcp");
});

test("authenticated mcp request can list tools statelessly", async () => {
  const response = await handleWebRequest(
    mcpRequest("/mcp", {
      authorization: "Bearer oauth-token",
      body: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    }),
    buildConfig(),
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.id, 2);
  assert.ok(body.result.tools.some((tool) => tool.name === "list_datasets"));
});

test("vercel rewrite targets route to the shared mcp function", () => {
  const vercelConfig = JSON.parse(fs.readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  const rewrites = vercelConfig.rewrites.map((rewrite) => [rewrite.source, rewrite.destination]);

  assert.deepEqual(rewrites, [
    ["/mcp", "/api/mcp"],
    ["/.well-known/oauth-protected-resource", "/api/mcp"],
    ["/.well-known/oauth-protected-resource/mcp", "/api/mcp"],
    ["/support/mcp", "/api/mcp"],
    ["/client/mcp", "/api/mcp"],
    ["/.well-known/oauth-protected-resource/support/mcp", "/api/mcp"],
    ["/.well-known/oauth-protected-resource/client/mcp", "/api/mcp"],
  ]);
  const rootConfig = JSON.parse(fs.readFileSync(new URL("../../vercel.json", import.meta.url), "utf8"));
  assert.deepEqual(rootConfig.rewrites, vercelConfig.rewrites, "the repo-root vercel.json routes the same paths");
});

test("initialize tells the client to ask which account when there are several", async () => {
  const response = await handleWebRequest(
    mcpRequest("/mcp", { authorization: "Bearer oauth-token" }),
    buildConfig(),
  );

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.match(body.result.instructions, /list_my_accounts/);
  assert.match(body.result.instructions, /ask them; never guess/);
  assert.match(body.result.instructions, /docs\.growthnirvana\.com/);
  assert.match(body.result.instructions, /get_guide\(topic\)/);
  assert.equal(body.result.serverInfo.version, "1.19.0");
});

function toolCall(name, args = {}) {
  return { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } };
}

function railsJson(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("a token GN rejects mid-session returns 401 invalid_token so the client signs in again", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = async () =>
    railsJson(401, { data: null, errors: [{ code: "invalid_token", message: "The access token expired" }] });

  const response = await handleWebRequest(
    mcpRequest("/mcp", { authorization: "Bearer expired-token", body: toolCall("list_my_accounts") }),
    buildConfig(),
  );

  assert.equal(response.status, 401);
  const challenge = response.headers.get("www-authenticate");
  assert.match(challenge, /^Bearer /);
  assert.match(challenge, /error="invalid_token"/);
  assert.match(
    challenge,
    /resource_metadata="https:\/\/mcp\.growthnirvana\.com\/\.well-known\/oauth-protected-resource\/mcp"/,
  );
});

test("a revoked token is a 401 even when Rails sends no error code", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = async () => new Response("", { status: 401 });

  const response = await handleWebRequest(
    mcpRequest("/mcp", { authorization: "Bearer revoked-token", body: toolCall("list_my_accounts") }),
    buildConfig(),
  );

  assert.equal(response.status, 401);
  assert.match(response.headers.get("www-authenticate"), /error="invalid_token"/);
});

test("insufficient_scope stays a tool error with its next_step", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = async () =>
    railsJson(403, {
      data: null,
      errors: [
        {
          code: "insufficient_scope",
          message: "This sign-in can't run reports",
          required_scope_label: "Run reports",
        },
      ],
    });

  const response = await handleWebRequest(
    mcpRequest("/mcp", { authorization: "Bearer oauth-token", body: toolCall("list_my_accounts") }),
    buildConfig(),
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("www-authenticate"), null);
  const body = await response.json();
  assert.equal(body.result.isError, true);
  const error = JSON.parse(body.result.content[0].text).error;
  assert.equal(error.status, 403);
  assert.equal(error.code, "insufficient_scope");
  assert.match(error.next_step, /reconnect Growth Nirvana and tick it on the consent screen/);
});

test("a successful tool call is unaffected by auth tracking", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = async () => railsJson(200, { data: [{ id: 1, name: "Acme", role: "owner" }], errors: [] });

  const response = await handleWebRequest(
    mcpRequest("/mcp", { authorization: "Bearer oauth-token", body: toolCall("list_my_accounts") }),
    buildConfig(),
  );

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.notEqual(body.result.isError, true);
});
