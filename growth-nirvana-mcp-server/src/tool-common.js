// What every tool module shares: the account field, id and JSON shapes, and the MCP annotation
// sets. server.js and the per-area tool modules (connection-tools.js...) import these, so a tool
// declared in its own module looks the same as one declared in server.js.
import { z } from "zod";

const ACCOUNT_ID_DESCRIPTION =
  "Growth Nirvana account id (from list_my_accounts). A signed-in user may belong to several client accounts: if they haven't said which one and list_my_accounts returns more than one, ask them before calling. 'self' (the default) works only when the user has exactly one account.";
export const accountField = z
  .union([z.literal("self"), z.string().min(1), z.number()])
  .describe(ACCOUNT_ID_DESCRIPTION);
export const accountOptional = z.object({ account_id: accountField.optional() });
// For tools whose route is the account itself (/accounts/:id/...): a real id, never "self".
export const explicitAccountId = z
  .union([z.string().regex(/^\d+$/, "a numeric account id"), z.number().int().positive()])
  .describe("The Growth Nirvana account id (from list_my_accounts or get_my_organization).");
export const idField = z.union([z.string(), z.number()]);
export const jsonObject = z.record(z.string(), z.any());

// The same in both auth modes: the caller names the account, or gets "self". With OAuth, Rails
// checks the signed-in user's membership in that account on every call and resolves "self"
// only when the user has exactly one account.
export function normalizeAccountId(value) {
  if (value === undefined || value === null || value === "") return "self";
  return String(value);
}

// MCP tool annotations. Every tool takes one of these (get_guide and suggest_dataset_context keep
// their own read-only sets):
// - readAnnotations: only reads; changes nothing in GN, BigQuery or a platform.
// - writeAnnotations: adds or starts something (a record, a run) without deleting or overwriting.
// - writeIdempotentAnnotations: a non-destructive write that changes nothing more when repeated.
// - destructiveAnnotations: can delete, cancel, kill, replace or overwrite saved content or data,
//   directly or through one of its commands or routes.
// - destructiveIdempotentAnnotations: destructive, but repeating it with the same input changes
//   nothing more (a cancel, a kill, a PUT, a PATCH to the same values).
export const readAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};
export const writeAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};
export const writeIdempotentAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};
export const destructiveAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};
export const destructiveIdempotentAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
};
