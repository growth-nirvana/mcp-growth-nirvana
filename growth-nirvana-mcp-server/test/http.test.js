import test from "node:test";
import assert from "node:assert/strict";
import { railsGet, railsPatch, railsPost, railsPut, toToolError } from "../src/http.js";

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(payload);
    },
  };
}

test("toToolError maps 401/403/422 status hints", () => {
  const authError = toToolError({ status: 401, code: "invalid_key", message: "bad key" });
  const forbiddenError = toToolError({
    status: 403,
    code: "master_key_required",
    message: "forbidden",
  });
  const missingScopeError = toToolError({
    status: 403,
    code: "missing_scope",
    message: "Missing required scope: read:dataset_contexts",
    errors: [{ code: "missing_scope", message: "Missing required scope: read:dataset_contexts" }],
  });
  const validationError = toToolError({
    status: 422,
    code: "invalid_params",
    message: "bad params",
  });

  assert.equal(authError.isError, true);
  assert.match(authError.content[0].text, /invalid_or_missing_key/);
  assert.match(forbiddenError.content[0].text, /scope_or_account_mismatch/);
  assert.match(missingScopeError.content[0].text, /"status_hint": "missing_scope"/);
  assert.match(missingScopeError.content[0].text, /read:dataset_contexts/);
  assert.match(validationError.content[0].text, /invalid_request_params/);
});

test("toToolError includes raw response body when present", () => {
  const toolError = toToolError({
    status: 400,
    code: "unknown_error",
    message: "Bad Request",
    raw_body: "ActionController::ParameterMissing",
  });

  assert.match(toolError.content[0].text, /ActionController::ParameterMissing/);
});

test("railsGet does not retry 401 auth failures", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse(401, {
      data: null,
      errors: [{ code: "invalid_key", message: "invalid API key" }],
    });
  };

  await assert.rejects(
    () =>
      railsGet({
        baseUrl: "https://example.com/api/v1/mcp",
        apiKey: "secret",
        path: "/accounts/1/datasets",
        params: {},
        accountId: "1",
        timeoutMs: 1000,
        maxRetries: 3,
        backoffBaseMs: 1,
      }),
    (err) => err?.status === 401 && err?.code === "invalid_key",
  );

  assert.equal(calls, 1);
});

test("railsGet does not retry 403 or 422 failures", async () => {
  let calls403 = 0;
  globalThis.fetch = async () => {
    calls403 += 1;
    return jsonResponse(403, {
      data: null,
      errors: [{ code: "master_key_required", message: "master key required" }],
    });
  };

  await assert.rejects(
    () =>
      railsGet({
        baseUrl: "https://example.com/api/v1/mcp",
        apiKey: "secret",
        path: "/accounts/search",
        params: { q: "Stackmatix" },
        accountId: "global",
        timeoutMs: 1000,
        maxRetries: 3,
        backoffBaseMs: 1,
      }),
    (err) => err?.status === 403 && err?.code === "master_key_required",
  );
  assert.equal(calls403, 1);

  let calls422 = 0;
  globalThis.fetch = async () => {
    calls422 += 1;
    return jsonResponse(422, {
      data: null,
      errors: [{ code: "invalid_params", message: "bad include value" }],
    });
  };

  await assert.rejects(
    () =>
      railsGet({
        baseUrl: "https://example.com/api/v1/mcp",
        apiKey: "secret",
        path: "/accounts/1/datasets/2",
        params: { include: "bogus" },
        accountId: "1",
        timeoutMs: 1000,
        maxRetries: 3,
        backoffBaseMs: 1,
      }),
    (err) => err?.status === 422 && err?.code === "invalid_params",
  );
  assert.equal(calls422, 1);
});

test("railsGet retries 429 once then succeeds", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return jsonResponse(429, {
        data: null,
        errors: [{ code: "rate_limited", message: "slow down" }],
      });
    }
    return jsonResponse(200, { data: [{ id: 1 }], meta: { page: 1, per_page: 20, total: 1 }, errors: [] });
  };

  const body = await railsGet({
    baseUrl: "https://example.com/api/v1/mcp",
    apiKey: "secret",
    path: "/accounts/1/datasets",
    params: { page: 1, per_page: 20 },
    accountId: "1",
    timeoutMs: 1000,
    maxRetries: 2,
    backoffBaseMs: 1,
  });

  assert.equal(calls, 2);
  assert.deepEqual(body.data, [{ id: 1 }]);
  assert.deepEqual(body.meta, { page: 1, per_page: 20, total: 1 });
});

test("railsGet serializes pagination and updated_since query params", async () => {
  let urlSeen = "";
  let authHeader = "";
  globalThis.fetch = async (url, options) => {
    urlSeen = url;
    authHeader = options.headers.Authorization;
    return jsonResponse(200, { data: [], meta: { page: 2, per_page: 5, total: 0 }, errors: [] });
  };

  await railsGet({
    baseUrl: "https://example.com/api/v1/mcp",
    apiKey: "secret",
    path: "/accounts/77/transformation_models",
    params: {
      page: 2,
      per_page: 5,
      updated_since: "2026-03-07T00:00:00Z",
    },
    accountId: "77",
    timeoutMs: 1000,
    maxRetries: 0,
  });

  assert.match(urlSeen, /accounts\/77\/transformation_models/);
  assert.match(urlSeen, /api\/v1\/mcp\/accounts\/77\/transformation_models/);
  assert.match(urlSeen, /page=2/);
  assert.match(urlSeen, /per_page=5/);
  assert.match(urlSeen, /updated_since=2026-03-07T00%3A00%3A00Z/);
  assert.equal(authHeader, "Bearer secret");
});

test("railsGet forwards OAuth bearer token without API key header", async () => {
  let authHeader = "";
  let apiKeyHeader = "unset";
  globalThis.fetch = async (_url, options) => {
    authHeader = options.headers.Authorization;
    apiKeyHeader = options.headers["X-API-Key"];
    return jsonResponse(200, { data: [], meta: { page: 1, per_page: 20, total: 0 }, errors: [] });
  };

  await railsGet({
    baseUrl: "https://example.com/api/v1/mcp",
    authMode: "oauth",
    oauthBearerToken: "oauth-token",
    path: "/accounts/self/datasets",
    params: {},
    accountId: "self",
    timeoutMs: 1000,
    maxRetries: 0,
  });

  assert.equal(authHeader, "Bearer oauth-token");
  assert.equal(apiKeyHeader, undefined);
});

test("railsGet preserves /api/v1/mcp base path for leading-slash routes", async () => {
  let urlSeen = "";
  globalThis.fetch = async (url) => {
    urlSeen = url;
    return jsonResponse(200, { data: [], meta: { page: 1, per_page: 20, total: 0 }, errors: [] });
  };

  await railsGet({
    baseUrl: "https://app.growthnirvana.com/api/v1/mcp",
    apiKey: "secret",
    path: "/accounts/search",
    params: { q: "Stackmatix" },
    accountId: "global",
    timeoutMs: 1000,
    maxRetries: 0,
  });

  assert.equal(
    urlSeen,
    "https://app.growthnirvana.com/api/v1/mcp/accounts/search?q=Stackmatix",
  );
});

test("railsPost sends json body with headers", async () => {
  let methodSeen = "";
  let contentTypeSeen = "";
  let requestBody = null;
  globalThis.fetch = async (_url, options) => {
    methodSeen = options.method;
    contentTypeSeen = options.headers["Content-Type"];
    requestBody = JSON.parse(options.body);
    return jsonResponse(202, { data: { id: 1 }, errors: [] });
  };

  await railsPost({
    baseUrl: "https://example.com/api/v1/mcp",
    apiKey: "secret",
    path: "/accounts/self/query_executions",
    params: {},
    body: { queryExecution: { query: "SELECT 1" } },
    accountId: "self",
    timeoutMs: 1000,
    maxRetries: 0,
  });

  assert.equal(methodSeen, "POST");
  assert.equal(contentTypeSeen, "application/json");
  assert.equal(requestBody.queryExecution.query, "SELECT 1");
});

test("railsPatch sends patch requests", async () => {
  let methodSeen = "";
  globalThis.fetch = async () => {
    methodSeen = "PATCH";
    return jsonResponse(200, { data: { id: 9, state: "cancelled" }, errors: [] });
  };

  const body = await railsPatch({
    baseUrl: "https://example.com/api/v1/mcp",
    apiKey: "secret",
    path: "/accounts/self/query_executions/9/cancel",
    params: {},
    body: {},
    accountId: "self",
    timeoutMs: 1000,
    maxRetries: 0,
  });

  assert.equal(methodSeen, "PATCH");
  assert.equal(body.data.state, "cancelled");
});

test("railsPut sends json body with headers", async () => {
  let methodSeen = "";
  let contentTypeSeen = "";
  let requestBody = null;
  globalThis.fetch = async (_url, options) => {
    methodSeen = options.method;
    contentTypeSeen = options.headers["Content-Type"];
    requestBody = JSON.parse(options.body);
    return jsonResponse(200, { data: { colors: { primary: "#111111" } }, errors: [] });
  };

  const body = await railsPut({
    baseUrl: "https://example.com/api/v1/mcp",
    apiKey: "secret",
    path: "/accounts/self/brand_kit",
    params: {},
    body: { brandKit: { colors: { primary: "#111111" } } },
    accountId: "self",
    timeoutMs: 1000,
    maxRetries: 0,
  });

  assert.equal(methodSeen, "PUT");
  assert.equal(contentTypeSeen, "application/json");
  assert.equal(requestBody.brandKit.colors.primary, "#111111");
  assert.equal(body.data.colors.primary, "#111111");
});

const writeBase = {
  baseUrl: "https://example.com/api/v1/mcp",
  apiKey: "secret",
  path: "/accounts/1/report_specs/2/runs",
  params: {},
  accountId: "1",
  timeoutMs: 1000,
  maxRetries: 3,
  backoffBaseMs: 1,
};

function connectionError(code) {
  const err = new TypeError("fetch failed");
  err.cause = Object.assign(new Error(code), { code });
  return err;
}

test("railsGet retries 5xx", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return calls === 1 ? jsonResponse(503, { errors: [] }) : jsonResponse(200, { data: [] });
  };
  await railsGet({ ...writeBase, path: "/accounts/1/datasets" });
  assert.equal(calls, 2);
});

test("railsPost does not retry 5xx without an idempotency key", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse(502, { errors: [{ code: "bad_gateway", message: "upstream" }] });
  };
  await assert.rejects(
    () => railsPost({ ...writeBase, body: { reportRun: {} } }),
    (err) => err?.status === 502,
  );
  assert.equal(calls, 1);
});

test("railsPatch and railsPut do not retry 5xx without an idempotency key", async () => {
  for (const fn of [railsPatch, railsPut]) {
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return jsonResponse(500, { errors: [] });
    };
    await assert.rejects(() => fn({ ...writeBase, body: { name: "x" } }), (err) => err?.status === 500);
    assert.equal(calls, 1);
  }
});

test("railsPost retries 5xx when the body carries an idempotency key", async () => {
  for (const body of [
    { reportRun: { idempotencyKey: "abc" } },
    { connectorId: "1", idempotencyKey: "abc" },
    { idempotency_key: "abc" },
  ]) {
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return calls === 1 ? jsonResponse(503, { errors: [] }) : jsonResponse(201, { data: { id: 9 } });
    };
    const result = await railsPost({ ...writeBase, body });
    assert.equal(calls, 2);
    assert.equal(result.data.id, 9);
  }
});

test("railsPost treats a blank idempotency key as absent", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse(503, { errors: [] });
  };
  await assert.rejects(() => railsPost({ ...writeBase, body: { reportRun: { idempotencyKey: undefined } } }));
  assert.equal(calls, 1);
});

test("railsPost retries 429 without an idempotency key", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return calls === 1
      ? jsonResponse(429, { errors: [{ code: "rate_limited", message: "slow down" }] })
      : jsonResponse(201, { data: { id: 1 } });
  };
  await railsPost({ ...writeBase, body: { reportRun: {} } });
  assert.equal(calls, 2);
});

test("railsPost retries a connection that was never made", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) throw connectionError("ECONNREFUSED");
    return jsonResponse(201, { data: { id: 1 } });
  };
  await railsPost({ ...writeBase, body: { reportRun: {} } });
  assert.equal(calls, 2);
});

test("railsPost does not retry a connection reset without an idempotency key", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw connectionError("ECONNRESET");
  };
  await assert.rejects(() => railsPost({ ...writeBase, body: { reportRun: {} } }));
  assert.equal(calls, 1);
});

test("railsGet retries a connection reset", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) throw connectionError("ECONNRESET");
    return jsonResponse(200, { data: [] });
  };
  await railsGet({ ...writeBase, path: "/accounts/1/datasets" });
  assert.equal(calls, 2);
});

test("railsPost does not retry a timeout and keeps the timeout error", async () => {
  let calls = 0;
  globalThis.fetch = async (_url, options) => {
    calls += 1;
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        reject(err);
      });
    });
  };
  await assert.rejects(
    () => railsPost({ ...writeBase, timeoutMs: 20, body: { reportRun: {} } }),
    (err) => err?.name === "RequestTimeoutError" && err?.code === "timeout",
  );
  assert.equal(calls, 1);
});

function textResponse(status, text, contentType) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(contentType ? { "content-type": contentType } : {}),
    async text() {
      return text;
    },
  };
}

test("an HTML error page is dropped from raw_body and the message", async () => {
  const html = `<!DOCTYPE html>\n<html><head><title>We're sorry</title></head><body>${"x".repeat(5000)}</body></html>`;
  globalThis.fetch = async () => textResponse(500, html, "text/html; charset=utf-8");

  let caught;
  await assert.rejects(
    () => railsGet({ ...writeBase, maxRetries: 0, path: "/accounts/1/datasets" }),
    (err) => {
      caught = err;
      return true;
    },
  );
  assert.equal(caught.raw_body, null);
  assert.equal(caught.message, "Request failed with status 500");

  const payload = JSON.parse(toToolError(caught).content[0].text).error;
  assert.equal(payload.raw_body, null);
  assert.equal(payload.status, 500);
  assert.equal(payload.message, "Request failed with status 500");
});

test("toToolError drops HTML raw_body even without a content type", () => {
  const payload = JSON.parse(
    toToolError({ status: 502, raw_body: "<html><body>Bad gateway</body></html>" }).content[0].text,
  ).error;
  assert.equal(payload.raw_body, null);
});

test("a long non-HTML raw_body is cut to 500 characters", () => {
  const payload = JSON.parse(
    toToolError({
      status: 400,
      code: "invalid_params",
      message: "bad",
      next_step: null,
      errors: [{ code: "invalid_params", message: "bad" }],
      raw_body: "e".repeat(2000),
    }).content[0].text,
  ).error;
  assert.equal(payload.raw_body.length, 501);
  assert.ok(payload.raw_body.startsWith("e".repeat(500)));
  assert.equal(payload.status, 400);
  assert.equal(payload.code, "invalid_params");
  assert.equal(payload.message, "bad");
  assert.deepEqual(payload.errors, [{ code: "invalid_params", message: "bad" }]);
  assert.ok("next_step" in payload);
});

test("a long plain-text error body is cut on the thrown error too", async () => {
  globalThis.fetch = async () => textResponse(400, "ActionController::ParameterMissing ".repeat(100), "text/plain");
  await assert.rejects(
    () => railsGet({ ...writeBase, maxRetries: 0, path: "/accounts/1/datasets" }),
    (err) => err.raw_body.length === 501 && err.message.length === 501,
  );
});
