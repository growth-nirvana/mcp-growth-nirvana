import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.js";

function buildServer() {
  return createServer({
    baseUrl: "https://example.com/api/v1/mcp",
    apiKey: "secret",
    timeoutMs: 1000,
    maxRetries: 0,
  });
}

function registeredTools() {
  return Object.entries(buildServer()._registeredTools || {});
}

test("every tool has a title and annotations", () => {
  const tools = registeredTools();
  assert.ok(tools.length >= 70, `expected the full tool list, got ${tools.length}`);

  for (const [name, tool] of tools) {
    assert.equal(typeof tool.title, "string", `${name}: missing title`);
    assert.ok(tool.title.trim().length > 0, `${name}: blank title`);
    assert.ok(tool.annotations && typeof tool.annotations === "object", `${name}: missing annotations`);
  }
});

test("every tool is read-only or says whether it is destructive", () => {
  for (const [name, tool] of registeredTools()) {
    const { readOnlyHint, destructiveHint, idempotentHint, openWorldHint } = tool.annotations ?? {};
    assert.equal(typeof readOnlyHint, "boolean", `${name}: readOnlyHint must be set`);
    assert.equal(typeof destructiveHint, "boolean", `${name}: destructiveHint must be set`);
    assert.equal(typeof idempotentHint, "boolean", `${name}: idempotentHint must be set`);
    assert.equal(typeof openWorldHint, "boolean", `${name}: openWorldHint must be set`);
    if (readOnlyHint) {
      assert.equal(destructiveHint, false, `${name}: a read-only tool can't be destructive`);
    }
  }
});

const DESTRUCTIVE_TOOLS = [
  "aria_connector_command",
  "hotglue_connector_command",
  "kill_connector_job",
  "cancel_query_execution",
  "cancel_report_run",
  "update_brand_kit",
  "update_report_spec",
  "update_report_template",
  "update_dataset_context",
  "update_connector_linked_source",
  "restore_connector_linked_source",
  "platform_request",
  "run_platform_request",
  "create_statement_execution",
  "run_connector_job",
  "delete_connection",
  "cancel_run",
  "backfill_connection",
  "change_dataset_package_version",
  "rollback_dataset_package_version",
  "uninstall_dataset_package",
  "delete_transformation_model",
  "delete_report_spec",
  "archive_account",
  "remove_member",
  "cancel_dataset_run",
  "delete_hotglue_connection",
];

test("tools that can delete, cancel, kill or overwrite are marked destructive", () => {
  const tools = buildServer()._registeredTools;
  for (const name of DESTRUCTIVE_TOOLS) {
    assert.ok(tools[name], `${name}: not registered`);
    assert.equal(tools[name].annotations.readOnlyHint, false, `${name}: readOnlyHint`);
    assert.equal(tools[name].annotations.destructiveHint, true, `${name}: destructiveHint`);
  }
});

test("no tool that writes is marked read-only", () => {
  const writes = [
    ...DESTRUCTIVE_TOOLS,
    "add_connector_accounts",
    "install_all_paid_pro",
    "create_dataset",
    "create_dataset_bundle_export",
    "create_report_template",
    "create_report_spec",
    "run_report_spec",
    "create_connection",
    "start_sign_in",
    "set_connection_accounts",
    "set_connection_streams",
    "update_connection_settings",
    "run_connection",
    "backfill_connection",
    "restore_connection",
    "revert_connection",
    "set_connection_schedule",
    "set_run_after",
    "pause_connection",
    "resume_connection",
    "restore_dataset_package",
    "create_transformation_model",
    "update_transformation_model",
    "revert_transformation_model",
    "restore_transformation_model",
    "revert_report_spec",
    "restore_report_spec",
    "revert_dataset",
    "restore_dataset",
    "restore_account",
    "create_account",
    "rename_account",
    "invite_member",
    "set_member_role",
    "set_member_switches",
    "restore_member",
    "run_dataset",
    "run_transformation_model",
  ];
  const tools = buildServer()._registeredTools;
  for (const name of writes) {
    assert.equal(tools[name].annotations.readOnlyHint, false, `${name}: readOnlyHint`);
  }
});

test("read tools are read-only", () => {
  const tools = buildServer()._registeredTools;
  for (const name of [
    "list_my_accounts",
    "get_guide",
    "get_connector_linked_source",
    "list_connector_jobs",
    "get_platform_request",
    "get_query_execution",
    "create_query_execution",
    "create_dry_run",
    "get_brand_kit",
    "list_connections",
    "get_connection",
    "list_connection_runs",
    "list_connection_sources",
    "get_connection_history",
    "get_connection_schedule",
    "get_dataset_package",
    "get_dataset_package_upgrade_plan",
    "list_transformation_model_versions",
    "list_report_spec_versions",
    "list_dataset_versions",
    "list_account_versions",
    "get_my_organization",
    "get_organization",
    "list_members",
    "get_run",
    "list_model_runs",
  ]) {
    assert.equal(tools[name].annotations.readOnlyHint, true, `${name}: readOnlyHint`);
    assert.equal(tools[name].annotations.destructiveHint, false, `${name}: destructiveHint`);
  }
});

test("create_statement_execution is the one SQL tool that changes tables", () => {
  const tools = buildServer()._registeredTools;
  const statement = tools.create_statement_execution;
  assert.equal(statement.title, "Run a DML or DDL statement");
  assert.deepEqual(statement.annotations, {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  });
  assert.match(statement.description, /run:sql_statements/);
  assert.match(statement.description, /manager/);
  assert.match(statement.description, /ask before running/);
  assert.match(statement.description, /get_query_execution/);

  const query = tools.create_query_execution;
  assert.equal(query.annotations.readOnlyHint, true);
  assert.equal(query.annotations.destructiveHint, false);
  assert.match(query.description, /SELECT only/);
  assert.match(query.description, /create_statement_execution/);
});
