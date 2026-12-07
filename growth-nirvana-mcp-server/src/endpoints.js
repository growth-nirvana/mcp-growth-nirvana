import { createHash } from "node:crypto";
import { railsGet } from "./http.js";
import { PROTECTED_RESOURCE_METADATA_PREFIX } from "./oauth.js";
import { CLIENT_PROFILE, SUPPORT_PROFILE } from "./profiles.js";

// The MCP paths this server answers. One codebase, two servers:
// - /support/mcp: every tool, for Growth Nirvana support only (other sign-ins get 403).
// - /client/mcp: the client server (no staff-only tools). Temporary path for testing; it becomes
//   /mcp when MCP_ROOT_PROFILE=client.
// - /mcp (MCP_RESOURCE_PATH) and /api/mcp: MCP_ROOT_PROFILE "full" (default) serves every tool
//   with no GN-support check, as before the split; "client" serves the client server.
export const SUPPORT_PATH = "/support/mcp";
export const CLIENT_PATH = "/client/mcp";

export function rootEndpoint(config) {
  return {
    path: config.resourcePath || "/mcp",
    profile: config.rootProfile === "client" ? CLIENT_PROFILE : SUPPORT_PROFILE,
    supportOnly: false,
  };
}

export function endpointFor(pathname, config) {
  if (pathname === SUPPORT_PATH) return { path: SUPPORT_PATH, profile: SUPPORT_PROFILE, supportOnly: true };
  if (pathname === CLIENT_PATH) return { path: CLIENT_PATH, profile: CLIENT_PROFILE, supportOnly: false };
  if (pathname === (config.resourcePath || "/mcp") || pathname === "/api/mcp") return rootEndpoint(config);
  return null;
}

// /.well-known/oauth-protected-resource is the root's; /.well-known/oauth-protected-resource<path>
// is that path's (RFC 9728 inserts the well-known segment before the resource's path).
export function metadataEndpointFor(pathname, config) {
  if (pathname === PROTECTED_RESOURCE_METADATA_PREFIX) return rootEndpoint(config);
  if (!pathname.startsWith(`${PROTECTED_RESOURCE_METADATA_PREFIX}/`)) return null;
  return endpointFor(pathname.slice(PROTECTED_RESOURCE_METADATA_PREFIX.length), config);
}

// Is this sign-in GN support? GN's GET /api/v1/mcp/me says so (data.gn_support: the user holds
// the gn_support role in an account that isn't deleted). A yes is kept for a minute per token so
// every MCP request doesn't ask GN again; a no is never kept, so a newly granted role works at once.
const SUPPORT_CACHE_MS = 60_000;
const SUPPORT_CACHE_MAX = 1_000;
const supportCache = new Map();

function tokenKey(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

export function clearSupportCache() {
  supportCache.clear();
}

// { ok: true } or { ok: false, reason: "not_gn_support" | "invalid_token" | "support_check_failed" }.
// Internal (API key) mode runs with the server operator's own key, which GN limits itself: allowed.
export async function checkGnSupport(config) {
  if (config.authMode !== "oauth") return { ok: true };

  const key = tokenKey(config.oauthBearerToken);
  const expiresAt = supportCache.get(key);
  if (expiresAt && expiresAt > Date.now()) return { ok: true };

  try {
    const body = await railsGet({
      baseUrl: config.baseUrl,
      authMode: config.authMode,
      oauthBearerToken: config.oauthBearerToken,
      toolName: "support_check",
      path: "/me",
      params: {},
      accountId: "me",
      timeoutMs: config.timeoutMs,
      maxRetries: config.maxRetries,
    });
    if (body?.data?.gn_support !== true) return { ok: false, reason: "not_gn_support" };
    if (supportCache.size >= SUPPORT_CACHE_MAX) supportCache.clear();
    supportCache.set(key, Date.now() + SUPPORT_CACHE_MS);
    return { ok: true };
  } catch (error) {
    if (error?.status === 401) return { ok: false, reason: "invalid_token" };
    if (error?.status && error.status < 500) return { ok: false, reason: "not_gn_support" };
    return { ok: false, reason: "support_check_failed" };
  }
}
