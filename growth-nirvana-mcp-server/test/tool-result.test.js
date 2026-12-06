import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { z } from "zod";
import {
  createServer,
  toToolSuccess,
  queryRowLimit,
  PLATFORM_MAX_BYTES_DEFAULT,
  QUERY_ROW_LIMIT_MAX,
} from "../src/server.js";
import { MAX_RESULT_CHARS, sizeHintFor, sizedToolResult } from "../src/tool-result.js";

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(payload);
    },
  };
}

function buildServer() {
  return createServer({ baseUrl: "https://example.com/api/v1/mcp", apiKey: "secret", timeoutMs: 1000, maxRetries: 0 });
}

const row = (i) => ({ id: i, name: `campaign ${i}`, note: "x".repeat(200) });

test("success results are one compact JSON text block, no structuredContent", () => {
  const result = toToolSuccess({ account: { id: 1, name: "A" }, data: [{ id: 1 }], meta: { page: 1 }, errors: [] });
  assert.equal(result.structuredContent, undefined);
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0].type, "text");
  assert.equal(result.content[0].text, '{"account":{"id":1,"name":"A"},"data":[{"id":1}],"errors":[],"meta":{"page":1}}');
});

test("an oversized array result keeps the leading items that fit and says so in meta.truncated", () => {
  const data = Array.from({ length: 2_000 }, (_, i) => row(i));
  const result = toToolSuccess({ data, meta: { page: 1, total_count: 9_000 }, errors: [] }, { hint: "Use per_page." });
  assert.equal(result.isError, undefined);
  const text = result.content[0].text;
  assert.ok(text.length <= MAX_RESULT_CHARS);
  const payload = JSON.parse(text);
  assert.ok(payload.data.length > 0 && payload.data.length < 2_000);
  assert.deepEqual(payload.data[0], row(0));
  assert.deepEqual(payload.data.at(-1), row(payload.data.length - 1));
  assert.equal(payload.meta.page, 1);
  assert.deepEqual(payload.meta.truncated, { returned: payload.data.length, total_available: 9_000, hint: "Use per_page." });
});

test("the largest nested list is the one shortened (query rows, platform bodies)", () => {
  const rows = Array.from({ length: 3_000 }, (_, i) => row(i));
  const result = sizedToolResult({ data: { id: 5, run_state: "done", results: { rows, columns: ["id"] } }, errors: [] });
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.data.run_state, "done");
  assert.deepEqual(payload.data.results.columns, ["id"]);
  assert.ok(payload.data.results.rows.length < 3_000);
  assert.equal(payload.meta.truncated.list, "data.results.rows");
  assert.equal(payload.meta.truncated.total_available, 3_000);
  assert.equal(payload.meta.truncated.returned, payload.data.results.rows.length);
});

test("an oversized result with no list is an error saying what to ask for", () => {
  const result = sizedToolResult({ data: { sql: "x".repeat(150_000) }, errors: [] }, { hint: "includeSql: false." });
  assert.equal(result.isError, true);
  const { error } = JSON.parse(result.content[0].text);
  assert.equal(error.code, "result_too_large");
  assert.equal(error.next_step, "includeSql: false.");
});

test("an oversized image download comes back as an image block", () => {
  const base64 = "A".repeat(200_000);
  const result = sizedToolResult({
    data: { status: "completed", body: { content_type: "image/jpeg", byte_size: 150_000, base64 } },
    errors: [],
  });
  assert.equal(result.isError, undefined);
  assert.deepEqual(result.content[1], { type: "image", data: base64, mimeType: "image/jpeg" });
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.data.body.base64, null);
  assert.equal(payload.data.body.byte_size, 150_000);
});

test("an oversized non-image download is an error", () => {
  const result = sizedToolResult({
    data: { status: "completed", body: { content_type: "video/mp4", byte_size: 900_000, base64: "A".repeat(1_200_000) } },
    errors: [],
  });
  assert.equal(result.isError, true);
  assert.equal(JSON.parse(result.content[0].text).error.code, "result_too_large");
});

test("size hints name the inputs the tool takes", () => {
  assert.match(sizeHintFor(z.object({ page: z.number(), per_page: z.number() })), /per_page/);
  assert.match(sizeHintFor(z.object({ row_limit: z.number() })), /row_limit/);
  assert.match(sizeHintFor(z.object({ includeSql: z.boolean() })), /includeSql: false/);
  assert.match(sizeHintFor(z.object({ maxBytes: z.number() })), /maxBytes/);
});

test("get_query_execution leaves the row limit to GN unless given, and asks for at most 5,000", async () => {
  assert.equal(queryRowLimit({ includeResults: true }), undefined);
  assert.equal(queryRowLimit({ include: "results" }), undefined);
  assert.equal(queryRowLimit({}), undefined);
  assert.equal(queryRowLimit({ includeResults: true, row_limit: 1_000 }), 1_000);
  assert.equal(queryRowLimit({ includeResults: true, row_limit: 50_000 }), QUERY_ROW_LIMIT_MAX);

  const tool = buildServer()._registeredTools.get_query_execution;
  let urlSeen = "";
  globalThis.fetch = async (url) => {
    urlSeen = url;
    return jsonResponse(200, { data: { id: 1, run_state: "done" }, errors: [] });
  };
  await tool.handler({ account_id: "self", query_execution_id: 1, includeResults: true });
  assert.doesNotMatch(urlSeen, /row_limit/);
  await tool.handler({ account_id: "self", query_execution_id: 1, includeResults: true, row_limit: 50_000 });
  assert.match(urlSeen, /row_limit=5000/);
  await tool.handler({ account_id: "self", query_execution_id: 1 });
  assert.doesNotMatch(urlSeen, /row_limit/);
});

test("platform requests send a default maxBytes and keep an explicit one", async () => {
  const id = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
  const bodies = [];
  globalThis.fetch = async (_url, options) => {
    if (options?.method === "POST") {
      bodies.push(JSON.parse(options.body));
      return jsonResponse(202, { data: { platform_request_id: id, status: "queued" }, errors: [] });
    }
    return jsonResponse(200, { data: { platform_request_id: id, status: "completed", body: {} }, errors: [] });
  };
  const server = buildServer();
  const base = { account_id: "self", platform: "meta", method: "GET", path: "/me", connectorId: "hotglue_1" };
  await server._registeredTools.platform_request.handler(base);
  await server._registeredTools.run_platform_request.handler({ ...base, poll_interval_ms: 1 });
  await server._registeredTools.run_platform_request.handler({ ...base, maxBytes: 3_000_000, poll_interval_ms: 1 });
  assert.equal(bodies[0].platformRequest.maxBytes, PLATFORM_MAX_BYTES_DEFAULT);
  assert.equal(bodies[1].platformRequest.maxBytes, PLATFORM_MAX_BYTES_DEFAULT);
  assert.equal(bodies[2].platformRequest.maxBytes, 3_000_000);
});

test("run_platform_request waits 50 s by default and at most 200 s", async () => {
  const id = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
  const realNow = Date.now;
  let clock = 0;
  Date.now = () => clock;
  globalThis.fetch = async (_url, options) => {
    clock += 10_000;
    if (options?.method === "POST") return jsonResponse(202, { data: { platform_request_id: id }, errors: [] });
    return jsonResponse(200, { data: { platform_request_id: id, status: "running" }, errors: [] });
  };
  const tool = buildServer()._registeredTools.run_platform_request;
  const base = { account_id: "self", platform: "meta", method: "GET", path: "/me", connectorId: "hotglue_1", poll_interval_ms: 1 };
  try {
    clock = 0;
    const byDefault = await tool.handler(base);
    assert.match(JSON.parse(byDefault.content[0].text).error.message, /within 50000ms/);
    clock = 0;
    const capped = await tool.handler({ ...base, max_wait_ms: 600_000 });
    assert.match(JSON.parse(capped.content[0].text).error.message, /within 200000ms/);
  } finally {
    Date.now = realNow;
  }
});

test("both vercel.json files give api/mcp.js 300 seconds", () => {
  for (const file of ["../vercel.json", "../../vercel.json"]) {
    const config = JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
    assert.equal(config.functions["api/mcp.js"].maxDuration, 300);
  }
});
