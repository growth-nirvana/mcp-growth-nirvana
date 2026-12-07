import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, getGuide } from "../src/server.js";
import { GENERAL_TOPICS, normalizeTopic } from "../src/guides.js";
import { GUIDES } from "../src/guides-content.js";
import { buildGuidesModule } from "../scripts/build-guides.js";

const EXPECTED_TOPICS = [
  "bundle_query",
  "connections",
  "dataset_export",
  "discover",
  "fivetran_to_hotglue",
  "meta_creatives",
  "packages",
  "platform_requests",
  "report_builder",
  "report_debugging",
  "report_workflow",
  "scd_to_merge",
  "team",
  "transform_authoring",
  "undo",
];

function jsonResponse(status, payload, headers = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => lower[name.toLowerCase()] ?? null },
    async text() {
      return JSON.stringify(payload);
    },
  };
}

function buildServer() {
  return createServer({ baseUrl: "https://example.com/api/v1/mcp", apiKey: "secret", timeoutMs: 1000, maxRetries: 0 });
}

function instructionsOf(server) {
  return server.server._instructions;
}

// GN: account 360 has one guide; the caller can't use account 302 (404 like a missing account).
function mockGn(calls = []) {
  globalThis.fetch = async (url) => {
    calls.push(url);
    const headers360 = { "X-GN-Account-Id": "360", "X-GN-Account-Name": "Tribal%20Vision" };
    if (/\/accounts\/360\/guides$/.test(url)) {
      return jsonResponse(200, { data: [{ topic: "tribalvision_connections", title: "TribalVision connections", description: "Which connector serves which client." }], errors: [] }, headers360);
    }
    if (/\/accounts\/360\/guides\/tribalvision_connections$/.test(url)) {
      return jsonResponse(200, { data: { topic: "tribalvision_connections", title: "TribalVision connections", description: "d", content: "Use hotglue_95 for Google Ads." }, errors: [] }, headers360);
    }
    if (/\/accounts\/360\/guides\/[a-z_]+$/.test(url)) {
      return jsonResponse(404, { data: null, errors: [{ code: "guide_not_found", message: "no", topics: ["tribalvision_connections"] }] }, headers360);
    }
    if (/\/accounts\/302\//.test(url)) return jsonResponse(404, { data: null, errors: [{ code: "not_found", message: "Not found" }] });
    if (/\/accounts\/self\/guides/.test(url)) {
      return jsonResponse(422, { data: null, errors: [{ code: "account_required", message: "Pass one account_id" }] });
    }
    throw new Error(`unexpected ${url}`);
  };
  return calls;
}

test("the initialize instructions cover accounts, tools, workflow, rules and get_guide", () => {
  const text = instructionsOf(buildServer());
  for (const phrase of [
    "list_my_accounts",
    "never guess",
    "account_id on every call",
    "search_dataset_contexts",
    "get_dataset_context(datasetId, includeSql: true)",
    "create_query_execution",
    "run_platform_request",
    "get_ad_creative_media",
    "create_connection",
    "start_sign_in",
    "create_dry_run",
    "discover, then context, then query, then report",
    "_cost",
    "Dry-run every transformation",
    "explicit yes",
    "Never print credentials",
    "start_sign_in (credential)",
    "insufficient_scope",
    "get_guide(topic)",
    'get_guide(\\"index\\", account_id)'.replace(/\\/g, ""),
    "https://docs.growthnirvana.com",
  ]) {
    assert.ok(text.includes(phrase), `instructions mention ${phrase}`);
  }
  for (const topic of EXPECTED_TOPICS) assert.ok(text.includes(topic), `instructions name ${topic}`);
  assert.ok(text.length < 4000, `instructions stay short (${text.length})`);
});

test("guides-content.js is built from guides/*.md (run pnpm guides after editing a guide)", () => {
  const built = fs.readFileSync(new URL("../src/guides-content.js", import.meta.url), "utf8");
  assert.equal(built, buildGuidesModule());
  assert.deepEqual(GENERAL_TOPICS, EXPECTED_TOPICS);
});

test("get_guide index lists every general topic with a description", async () => {
  mockGn();
  const result = await buildServer()._registeredTools.get_guide.handler({ topic: "index" });
  const text = result.content[0].text;
  for (const topic of EXPECTED_TOPICS) assert.match(text, new RegExp(`- ${topic}: \\S`));
  assert.match(text, /Pass account_id \(from list_my_accounts\)/);
  assert.deepEqual(result.structuredContent.account_topics, []);
});

test("get_guide returns each general topic's full text without calling GN", async () => {
  const calls = mockGn();
  for (const topic of EXPECTED_TOPICS) {
    const result = await buildServer()._registeredTools.get_guide.handler({ topic });
    assert.equal(result.isError, undefined, topic);
    assert.equal(result.structuredContent.scope, "general");
    assert.match(result.content[0].text, /^# /);
    assert.ok(result.content[0].text.length > 500, `${topic} has content`);
    assert.ok(!result.content[0].text.startsWith("---"));
  }
  assert.equal(calls.length, 0);
});

test("get_guide accepts old skill names and spelling variants", async () => {
  assert.equal(normalizeTopic("growth-nirvana-bundle-query"), "bundle_query");
  assert.equal(normalizeTopic("growth-nirvana-fivetran-to-hotglue-package"), "fivetran_to_hotglue");
  assert.equal(normalizeTopic("Meta Creatives"), "meta_creatives");
  assert.equal(normalizeTopic("growth-nirvana"), "index");
  assert.equal(normalizeTopic("gn-report-debug-playwright"), "report_debugging");
  assert.equal(normalizeTopic("All Paid Pro"), "packages");
  const result = await getGuide(async () => assert.fail("no GN call"), { topic: "growth-nirvana-discover" });
  assert.equal(result.structuredContent.topic, "discover");
});

test("an unknown topic is a clear error listing the topics", async () => {
  mockGn();
  const result = await buildServer()._registeredTools.get_guide.handler({ topic: "nonsense", account_id: "360" });
  assert.equal(result.isError, true);
  const error = JSON.parse(result.content[0].text).error;
  assert.equal(error.code, "unknown_guide");
  assert.match(error.message, /There is no guide "nonsense"/);
  assert.match(error.message, /bundle_query/);
  assert.match(error.message, /This account's own topics: tribalvision_connections/);

  const odd = await buildServer()._registeredTools.get_guide.handler({ topic: "../302/secret" });
  assert.equal(odd.isError, true);
  assert.equal(JSON.parse(odd.content[0].text).error.code, "unknown_guide");
});

test("a client account's guides are listed and served for that account", async () => {
  const calls = mockGn();
  const tool = buildServer()._registeredTools.get_guide;
  const index = await tool.handler({ topic: "index", account_id: "360" });
  assert.match(index.content[0].text, /Guides for Tribal Vision \(account 360\)/);
  assert.match(index.content[0].text, /- tribalvision_connections: Which connector/);
  assert.deepEqual(index.structuredContent.account_topics, ["tribalvision_connections"]);

  const guide = await tool.handler({ topic: "tribalvision_connections", account_id: "360" });
  assert.equal(guide.content[0].text, "Use hotglue_95 for Google Ads.");
  assert.equal(guide.structuredContent.scope, "account");
  assert.deepEqual(guide.structuredContent.account, { id: 360, name: "Tribal Vision" });
  assert.ok(calls.every((url) => url.includes("/accounts/360/guides")));
});

test("client-scoped topics are not visible to other accounts", async () => {
  mockGn();
  const tool = buildServer()._registeredTools.get_guide;

  const index = await tool.handler({ topic: "index", account_id: "302" });
  assert.doesNotMatch(index.content[0].text, /tribalvision/);
  assert.deepEqual(index.structuredContent.account_topics, []);

  const other = await tool.handler({ topic: "tribalvision_connections", account_id: "302" });
  assert.equal(other.isError, true);
  assert.doesNotMatch(other.content[0].text, /hotglue_95/);

  const noAccount = await tool.handler({ topic: "tribalvision_connections" });
  assert.equal(noAccount.isError, true);
  assert.doesNotMatch(noAccount.content[0].text, /hotglue_95/);
});

test("tool descriptions carry the per-call rules", () => {
  const tools = buildServer()._registeredTools;
  assert.match(tools.create_dry_run.description, /Dry-run every transformation before handing it off/);
  assert.match(tools.create_query_execution.description, /meta\.bqDataset/);
  assert.match(tools.create_query_execution.description, /Never send transformation/);
  assert.match(tools.get_dataset_context.description, /includeSql: true/);
  assert.match(tools.add_connector_accounts.description, /explicit yes/);
  assert.match(tools.run_connector_job.description, /explicit yes/);
  assert.match(tools.kill_connector_job.description, /explicit yes/);
  assert.match(tools.get_connector_linked_source.description, /never repeat other config values/);
  assert.match(tools.update_brand_kit.description, /not component code/);
  for (const name of ["platform_request", "run_platform_request"]) {
    const description = tools[name].description;
    assert.match(description, /thumbnail_width=1080&thumbnail_height=1920/);
    assert.match(description, /defaults to 64x64/);
    assert.match(description, /full fbcdn URL, query string included, as path/);
    assert.match(description, /\(#10\)/);
    assert.match(description, /\/advideos/);
    assert.match(description, /previews return a business\.facebook\.com iframe/);
  }
  assert.match(tools.get_guide.description, /index/);
});

test("the meta_creatives guide documents option A", async () => {
  const text = (await getGuide(async () => assert.fail("no GN call"), { topic: "meta_creatives" })).content[0].text;
  assert.match(text, /thumbnail_width=1080&thumbnail_height=1920/);
  assert.match(text, /64×64/);
  assert.match(text, /whole fbcdn URL, query string included, as `path`/);
  assert.match(text, /\(#10\)/);
  assert.match(text, /\/act_\{id\}\/advideos/);
  assert.match(text, /iframe on business\.facebook\.com/);
});

test("guides call only tools this server has", () => {
  const tools = new Set(Object.keys(buildServer()._registeredTools));
  // A command of hotglue_connector_command, or a parameter, is not a tool.
  const notTools = new Set(["get_schedule", "set_schedule", "start_authorization", "trigger_sync"]);
  const sqlFunctions = /^(row_number|safe_cast|string_agg|safe_divide|date_trunc|current_date)$/;
  const unknown = [];
  for (const topic of GENERAL_TOPICS) {
    const text = GUIDES[topic].content;
    const called = [...text.matchAll(/\b([a-z]+(?:_[a-z0-9]+)+)\(/g)].map((match) => match[1]);
    const named = [...text.matchAll(/`((?:get|list|create|update|run|set|search|browse|start|restore|revert|delete|add|install|kill|cancel|change|rollback|uninstall|invite|remove|rename|archive|suggest|backfill|pause|resume)_[a-z_]+)`/g)].map(
      (match) => match[1],
    );
    for (const name of [...called, ...named]) {
      if (tools.has(name) || notTools.has(name) || sqlFunctions.test(name)) continue;
      if (/^(run_state|run_with_dependencies|run_with_liquid|run_after_dataset_id|start_date|end_date)$/.test(name)) continue;
      unknown.push(`${topic}: ${name}`);
    }
  }
  assert.deepEqual(unknown, []);
});

test("the guides point to the per-action tools; aria_connector_command only for GN support's Hotglue sign-in copy", () => {
  for (const topic of GENERAL_TOPICS) {
    const text = GUIDES[topic].content;
    assert.doesNotMatch(text, /request_credentials|configure_connection|list_connector_types|get_inbox_address/, topic);
    for (const line of text.split("\n").filter((line) => line.includes("aria_connector_command"))) {
      assert.match(line, /copy_hotglue_sign_in/, `${topic}: ${line}`);
    }
  }
});
