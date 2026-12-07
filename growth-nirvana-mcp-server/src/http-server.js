import { createServer as createHttpServer } from "node:http";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { getConfig } from "./config.js";
import { trackAuthFailures } from "./http.js";
import { createServer as createMcpServer } from "./server.js";
import { checkGnSupport, endpointFor, metadataEndpointFor, rootEndpoint } from "./endpoints.js";
import {
  bearerTokenFromHeader,
  buildWwwAuthenticate,
  protectedResourceMetadata,
} from "./oauth.js";

function jsonResponse(payload, { status = 200, headers = {} } = {}) {
  return Response.json(payload, {
    status,
    headers: {
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

function textResponse(text, { status = 200, headers = {} } = {}) {
  return new Response(text, {
    status,
    headers,
  });
}

function unauthorizedResponse(config, endpoint, error) {
  return textResponse("Unauthorized", {
    status: 401,
    headers: {
      "WWW-Authenticate": buildWwwAuthenticate(config, { error, endpoint }),
    },
  });
}

function supportOnlyResponse(config, reason) {
  if (reason === "support_check_failed") {
    return jsonResponse(
      { error: "support_check_failed", message: "Couldn't check with Growth Nirvana that this sign-in is GN support. Try again." },
      { status: 503 },
    );
  }
  return jsonResponse(
    {
      error: "gn_support_only",
      message: `This MCP server is for Growth Nirvana support. Use ${config.publicBaseUrl}${rootEndpoint(config).path} instead.`,
    },
    { status: 403 },
  );
}

export async function handleWebRequest(request, config = getConfig()) {
  const url = new URL(request.url);

  const metadataEndpoint = request.method === "GET" ? metadataEndpointFor(url.pathname, config) : null;
  if (metadataEndpoint) {
    const payload = protectedResourceMetadata(config, metadataEndpoint);
    console.error(
      "[growth-nirvana-mcp] protected_resource_metadata_response",
      JSON.stringify({
        method: request.method,
        path: url.pathname,
        status: 200,
        userAgent: request.headers.get("user-agent"),
        payload,
      }),
    );
    return jsonResponse(payload);
  }

  const endpoint = endpointFor(url.pathname, config);
  if (!endpoint) {
    return jsonResponse({ error: "not_found" }, { status: 404 });
  }

  if (request.method !== "POST") {
    return textResponse("Method Not Allowed", {
      status: 405,
      headers: {
        Allow: "POST",
      },
    });
  }

  let requestConfig = { ...config, profile: endpoint.profile };
  if (config.authMode === "oauth") {
    const bearerToken = bearerTokenFromHeader(request.headers.get("authorization"));
    if (!bearerToken) return unauthorizedResponse(config, endpoint);
    requestConfig = { ...requestConfig, oauthBearerToken: bearerToken };
  }

  if (endpoint.supportOnly) {
    const support = await checkGnSupport(requestConfig);
    if (support.reason === "invalid_token") return unauthorizedResponse(config, endpoint, "invalid_token");
    if (!support.ok) {
      console.error(
        "[growth-nirvana-mcp] support_only_refused",
        JSON.stringify({ path: url.pathname, reason: support.reason }),
      );
      return supportOnlyResponse(config, support.reason);
    }
  }

  const mcpServer = createMcpServer(requestConfig);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  try {
    await mcpServer.connect(transport);
    // JSON responses (no SSE) mean every tool call has finished before handleRequest returns, so
    // a GN 401 seen during the call can still become this response's status.
    const { result: response, authFailure } = await trackAuthFailures(() =>
      transport.handleRequest(request, {
        authInfo:
          requestConfig.authMode === "oauth"
            ? { token: requestConfig.oauthBearerToken }
            : undefined,
      }),
    );
    if (authFailure && requestConfig.authMode === "oauth") {
      console.error(
        "[growth-nirvana-mcp] oauth_token_rejected",
        JSON.stringify({ code: authFailure.code }),
      );
      return unauthorizedResponse(config, endpoint, "invalid_token");
    }
    return response;
  } catch (error) {
    console.error("[growth-nirvana-mcp] streamable_http_error", error);
    return jsonResponse({ error: "internal_server_error" }, { status: 500 });
  } finally {
    await transport.close();
  }
}

function headersFromNodeRequest(req) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers || {})) {
    if (Array.isArray(value)) headers.set(key, value.join(", "));
    else if (value !== undefined) headers.set(key, String(value));
  }
  return headers;
}

async function readNodeRequestBody(req) {
  if (req.body !== undefined) {
    if (typeof req.body === "string" || Buffer.isBuffer(req.body)) return req.body;
    return JSON.stringify(req.body);
  }

  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

export async function nodeRequestToWebRequest(req) {
  const headers = headersFromNodeRequest(req);
  const host = headers.get("host") || "localhost";
  const protocol = headers.get("x-forwarded-proto") || "http";
  const url = new URL(req.url || "/", `${protocol}://${host}`);
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const body = hasBody ? await readNodeRequestBody(req) : undefined;

  return new Request(url, {
    method: req.method,
    headers,
    body,
  });
}

export async function writeWebResponse(nodeResponse, webResponse) {
  nodeResponse.statusCode = webResponse.status;
  webResponse.headers.forEach((value, key) => {
    nodeResponse.setHeader(key, value);
  });

  const body = Buffer.from(await webResponse.arrayBuffer());
  nodeResponse.end(body);
}

export async function handleNodeRequest(req, res, config = getConfig()) {
  const request = await nodeRequestToWebRequest(req);
  const response = await handleWebRequest(request, config);
  await writeWebResponse(res, response);
}

export function startHttpServer({
  config = getConfig(),
  port = Number.parseInt(process.env.PORT || "3000", 10),
} = {}) {
  const server = createHttpServer((req, res) => {
    handleNodeRequest(req, res, config).catch((error) => {
      console.error("[growth-nirvana-mcp] http_server_error", error);
      res.statusCode = 500;
      res.end("Internal Server Error");
    });
  });

  server.listen(port, () => {
    console.error(`[growth-nirvana-mcp] HTTP server listening on :${port}`);
  });

  return server;
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], "file:").href) {
  startHttpServer();
}
