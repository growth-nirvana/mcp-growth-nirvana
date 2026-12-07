import test from "node:test";
import assert from "node:assert/strict";
import { handleWebRequest } from "../src/http-server.js";
import { GENERAL_TOPICS } from "../src/guides.js";
import { PROMPTS, promptText } from "../src/prompts.js";

const EXPECTED_PROMPTS = [
  "find-client-data",
  "weekly-paid-media-report",
  "connect-a-source",
  "add-a-transformation",
  "install-all-paid-pro",
  "undo-a-change",
  "manage-team",
  "debug-a-report",
];

const config = {
  authMode: "oauth",
  railsBaseUrl: "https://app.growthnirvana.com",
  baseUrl: "https://app.growthnirvana.com/api/v1/mcp",
  publicBaseUrl: "https://mcp.growthnirvana.com",
  resourcePath: "/mcp",
  resourceUrl: "https://mcp.growthnirvana.com/mcp",
  timeoutMs: 1000,
  maxRetries: 0,
};

async function rpc(method, params = {}) {
  const response = await handleWebRequest(
    new Request("https://mcp.growthnirvana.com/mcp", {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        "Mcp-Protocol-Version": "2025-03-26",
        Authorization: "Bearer oauth-token",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    config,
  );
  assert.equal(response.status, 200);
  return response.json();
}

test("initialize advertises prompts", async () => {
  const body = await rpc("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  });
  assert.ok(body.result.capabilities.prompts, "prompts capability");
});

test("prompts/list returns every workflow with a description and its arguments", async () => {
  const body = await rpc("prompts/list");
  const prompts = body.result.prompts;
  assert.deepEqual(prompts.map((prompt) => prompt.name).sort(), [...EXPECTED_PROMPTS].sort());
  for (const prompt of prompts) {
    assert.ok(prompt.description.length > 20, prompt.name);
    assert.ok(prompt.title, prompt.name);
    const args = prompt.arguments.map((arg) => arg.name);
    assert.ok(args.includes("account"), `${prompt.name} takes account`);
    for (const arg of prompt.arguments) {
      assert.equal(arg.required, false, `${prompt.name}.${arg.name} is optional`);
      assert.ok(arg.description, `${prompt.name}.${arg.name} has a description`);
    }
  }
  const byName = Object.fromEntries(prompts.map((prompt) => [prompt.name, prompt.arguments.map((arg) => arg.name)]));
  assert.deepEqual(byName["weekly-paid-media-report"], ["account", "dataset", "start_date", "end_date", "format"]);
  assert.deepEqual(byName["debug-a-report"], ["account", "report", "platform", "symptom"]);
});

test("every prompt's guide topic exists", () => {
  assert.deepEqual(PROMPTS.map((prompt) => prompt.name), EXPECTED_PROMPTS);
  for (const prompt of PROMPTS) assert.ok(GENERAL_TOPICS.includes(prompt.topic), `${prompt.name} -> ${prompt.topic}`);
});

test("prompts/get expands to get_guide instructions with the arguments filled in", async () => {
  const body = await rpc("prompts/get", {
    name: "weekly-paid-media-report",
    arguments: { account: "360", dataset: "9850", start_date: "2026-11-23", end_date: "2026-11-29", format: "deck" },
  });
  const [message] = body.result.messages;
  assert.equal(message.role, "user");
  const text = message.content.text;
  assert.match(text, /get_guide\("report_builder", account_id\)/);
  assert.match(text, /get_guide\("index", account_id\)/);
  assert.match(text, /from 2026-11-23 to 2026-11-29 as a deck/);
  assert.match(text, /Account: 360\./);
  assert.match(text, /Dataset: 9850\./);
  assert.match(text, /explicit yes/);
});

test("prompts/get without arguments asks for the account instead of guessing", async () => {
  for (const name of EXPECTED_PROMPTS) {
    const body = await rpc("prompts/get", { name, arguments: {} });
    const text = body.result.messages[0].content.text;
    const prompt = PROMPTS.find((entry) => entry.name === name);
    assert.match(text, new RegExp(`get_guide\\("${prompt.topic}", account_id\\)`), name);
    assert.match(text, /call list_my_accounts.*Never guess/, name);
    assert.doesNotMatch(text, /undefined|null/, name);
  }
});

test("blank arguments are treated as left out", () => {
  const prompt = PROMPTS.find((entry) => entry.name === "debug-a-report");
  const text = promptText(prompt, { account: "  ", report: "https://lookerstudio.google.com/x", platform: "" });
  assert.match(text, /Report: https:\/\/lookerstudio\.google\.com\/x\./);
  assert.doesNotMatch(text, /Platform:/);
  assert.match(text, /call list_my_accounts/);
});
