// Tool results sent once, compact, and small enough for every MCP client: claude.ai takes about
// 150,000 characters per result and Claude Code about 25,000 tokens. The payload goes out as one
// compact JSON text block (no structuredContent: no tool declares an outputSchema). A result over
// MAX_RESULT_CHARS keeps the leading items of its largest array and says so in meta.truncated;
// one with no array to cut, or a file too big to send, comes back as an error saying what to ask for.

// About 25,000 tokens of JSON: Claude Code's default MCP output limit.
export const MAX_RESULT_CHARS = 75_000;
// An image moved out of the JSON into an MCP image block: at most 3.75 MB raw (5 MB base64), the
// largest image a Claude client accepts.
export const MAX_IMAGE_BASE64_CHARS = 5_000_000;
const MAX_ARRAY_DEPTH = 4;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// What the caller can pass to get less back, from the tool's own input names.
export function sizeHintFor(inputSchema) {
  let keys = [];
  try {
    const shape = typeof inputSchema?.shape === "function" ? inputSchema.shape() : inputSchema?.shape;
    keys = Object.keys(shape || {});
  } catch {
    keys = [];
  }
  const has = (key) => keys.includes(key);
  const asks = [];
  if (has("row_limit")) asks.push("a lower row_limit, or aggregate more in SQL");
  if (has("per_page") && has("page")) asks.push("a smaller per_page, then page for the rest");
  if (has("perPage") && has("page")) asks.push("a smaller perPage, then page for the rest");
  if (has("includeSql")) asks.push("includeSql: false");
  if (has("maxBytes")) asks.push("fewer fields, a shorter date range or a smaller page size in query/body, or a lower maxBytes");
  if (has("excludeBody")) asks.push("excludeBody: true for the status only");
  if (has("limit")) asks.push("a lower limit");
  if (asks.length === 0) return "Ask for less: narrow the filters or the ids requested.";
  return `Ask for less: ${asks.join("; ")}.`;
}

// The largest array inside data (data itself, or nested up to MAX_ARRAY_DEPTH objects down).
function largestArray(value, path, depth, best) {
  if (Array.isArray(value)) {
    const size = JSON.stringify(value).length;
    if (!best || size > best.size) best = { path, array: value, size };
    return best;
  }
  if (!isPlainObject(value) || depth >= MAX_ARRAY_DEPTH) return best;
  for (const [key, child] of Object.entries(value)) {
    best = largestArray(child, [...path, key], depth + 1, best);
  }
  return best;
}

function withArrayAt(root, path, replacement) {
  if (path.length === 0) return replacement;
  const [head, ...rest] = path;
  return { ...root, [head]: withArrayAt(root[head], rest, replacement) };
}

function knownTotal(meta) {
  if (!isPlainObject(meta)) return null;
  for (const key of ["total_count", "totalCount", "total", "total_rows", "totalRows"]) {
    if (Number.isInteger(meta[key])) return meta[key];
  }
  return null;
}

function tooLargeError(message, hint, details = {}) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({ error: { code: "result_too_large", message, next_step: hint, ...details } }),
      },
    ],
    isError: true,
  };
}

// A platform media download ({content_type, byte_size, base64} body) too big for the JSON text:
// an image goes out as an image block; anything else is an error.
function mediaResult(payload, hint, maxChars) {
  const body = payload?.data?.body;
  if (!isPlainObject(body) || typeof body.base64 !== "string") return null;
  const contentType = String(body.content_type || "");
  const byteSize = body.byte_size ?? null;
  if (!contentType.startsWith("image/")) {
    return tooLargeError(
      `The file (${contentType || "unknown type"}, ${byteSize ?? "?"} bytes) is too large to return in a tool result (${maxChars} characters).`,
      "Use the file's URL directly instead of downloading it, or ask for a smaller rendition.",
      { content_type: contentType || null, byte_size: byteSize },
    );
  }
  if (body.base64.length > MAX_IMAGE_BASE64_CHARS) {
    return tooLargeError(
      `The image (${byteSize ?? "?"} bytes) is larger than the 3.75 MB an image result can carry.`,
      "Ask for a smaller rendition (for a Meta thumbnail, a smaller thumbnail_width / thumbnail_height).",
      { content_type: contentType, byte_size: byteSize },
    );
  }
  const { base64, ...rest } = body;
  const described = {
    ...payload,
    data: { ...payload.data, body: { ...rest, base64: null, returned_as: "image content block" } },
  };
  return {
    content: [
      { type: "text", text: JSON.stringify(described) },
      { type: "image", data: base64, mimeType: contentType },
    ],
  };
}

export function sizedToolResult(payload, { hint = sizeHintFor(undefined), maxChars = MAX_RESULT_CHARS } = {}) {
  const text = JSON.stringify(payload);
  if (text.length <= maxChars) return { content: [{ type: "text", text }] };

  const media = mediaResult(payload, hint, maxChars);
  if (media) return media;

  const found = largestArray(payload.data, [], 0, null);
  if (!found || found.array.length === 0) {
    return tooLargeError(
      `The result is ${text.length} characters, over the ${maxChars} a tool result can carry, and has no list to shorten.`,
      hint,
      { result_chars: text.length },
    );
  }

  const meta = isPlainObject(payload.meta) ? payload.meta : payload.meta === undefined ? {} : { value: payload.meta };
  const total = Math.max(found.array.length, knownTotal(payload.meta) ?? 0);
  const build = (count) => {
    const truncated = {
      returned: count,
      total_available: total,
      ...(found.path.length ? { list: `data.${found.path.join(".")}` } : {}),
      hint,
    };
    return JSON.stringify({
      ...payload,
      data: withArrayAt(payload.data, found.path, found.array.slice(0, count)),
      meta: { ...meta, truncated },
    });
  };

  // The most leading items that fit (whole items only, so the JSON is never cut mid-value).
  let lo = 0;
  let hi = found.array.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (build(mid).length <= maxChars) lo = mid;
    else hi = mid - 1;
  }
  const fitted = build(lo);
  if (fitted.length > maxChars || lo === 0) {
    return tooLargeError(
      `The result is ${text.length} characters, over the ${maxChars} a tool result can carry, even with its list shortened.`,
      hint,
      { result_chars: text.length },
    );
  }
  return { content: [{ type: "text", text: fitted }] };
}
