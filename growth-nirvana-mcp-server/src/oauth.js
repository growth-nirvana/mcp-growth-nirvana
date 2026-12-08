import { SUPPORT_ONLY_SCOPES, isClient } from "./profiles.js";

export const MCP_SCOPES = [
  "read:accounts",
  "read:connectors",
  "read:datasets",
  "read:dataset_contexts",
  "read:warehouse_tables",
  "read:warehouse_fields",
  "read:transformation_models",
  "read:data_transformations",
  "read:client_dataset_config",
  "read:report_templates",
  "write:report_templates",
  "read:report_specs",
  "write:report_specs",
  "run:reports",
  "read:report_runs",
  "read:published_reports",
  "read:brand_kits",
  "write:brand_kits",
  "run:query_executions",
  "run:sql_statements",
  "write:transformation_models",
  "read:activity",
  "write:accounts",
  "read:mcp_users",
  "write:members",
  "run:dry_runs",
  "run:data_transformation_executions",
  "run:packages",
  "run:dataset_bundle_exports",
  "write:dataset_contexts",
  "write:datasets",
  "write:hotglue_connections",
  "read:aria_connections",
  "write:aria_connections",
  "write:aria_hotglue_sign_in_copy",
  "read:usage",
  "write:usage",
];

export const PROTECTED_RESOURCE_METADATA_PREFIX = "/.well-known/oauth-protected-resource";

// endpoint: the MCP path a client signs in at ({ path, profile }, see endpoints.js). Each path is
// its own protected resource, so claude.ai and MCP Inspector can sign in at any of them. Left out,
// the root resource (config.resourceUrl).
export function protectedResourceMetadata(config, endpoint) {
  const resource = endpoint?.path ? `${config.publicBaseUrl}${endpoint.path}` : config.resourceUrl;
  const scopes = isClient(endpoint?.profile)
    ? MCP_SCOPES.filter((scope) => !SUPPORT_ONLY_SCOPES.includes(scope))
    : MCP_SCOPES;
  return {
    resource,
    authorization_servers: [config.railsBaseUrl],
    bearer_methods_supported: ["header"],
    scopes_supported: scopes,
  };
}

export function protectedResourceMetadataUrl(config, endpoint) {
  return `${config.publicBaseUrl}${PROTECTED_RESOURCE_METADATA_PREFIX}${endpoint?.path ?? "/mcp"}`;
}

export function buildWwwAuthenticate(config, { error, scope, endpoint } = {}) {
  const params = [];
  if (error) params.push(`error="${error}"`);
  params.push(`resource_metadata="${protectedResourceMetadataUrl(config, endpoint)}"`);
  if (scope) params.push(`scope="${scope}"`);
  return `Bearer ${params.join(", ")}`;
}

export function bearerTokenFromHeader(header) {
  const match = String(header || "").match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}
