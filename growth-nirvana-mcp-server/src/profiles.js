// One codebase, two MCP servers.
// - support: every tool, for Growth Nirvana support (/support/mcp refuses anyone else).
// - client: what a client account's own users need (the listed directory server). It leaves out
//   the staff-only tools below, the support-only guides, and the guide passages wrapped in
//   <!-- support --> ... <!-- /support --> (see stripGuideForProfile).
export const SUPPORT_PROFILE = "support";
export const CLIENT_PROFILE = "client";

// Tool name -> why a client user doesn't get it.
export const STAFF_ONLY_TOOLS = Object.freeze({
  hotglue_connector_command:
    "Hotglue connection commands (schedules, syncs, re-auth, Google Ads account scouting): Hotglue connections are run by GN support.",
  delete_hotglue_connection: "Removes a Hotglue connection after a switchover; GN support only.",
  add_connector_accounts: "Edits a Hotglue linked source's account list; GN support manages Hotglue connectors.",
  get_connector_linked_source:
    "Reads a Hotglue linked source's raw config (credentials removed, but still the full vendor config); staff tooling.",
  update_connector_linked_source: "Writes a Hotglue linked source; GN support only.",
  list_connector_linked_source_snapshots: "Hotglue linked-source snapshots; only useful with the Hotglue write tools.",
  restore_connector_linked_source: "Writes a Hotglue linked-source snapshot back; GN support only.",
  run_connector_job: "Starts Hotglue jobs (and Aria runs, which clients start with run_connection / backfill_connection).",
  list_connector_jobs: "Hotglue job history (Aria run history is list_connection_runs).",
  kill_connector_job: "Stops Hotglue jobs (an Aria sync is stopped with cancel_run).",
  aria_connector_command:
    "The catch-all Aria command: clients use the per-action connection tools; it also carries the GN-support-only check/copy_hotglue_sign_in and Hotglue-era delete_connection.",
  search_accounts: "Searches every account in GN; master API key only (signed-in users get 403 and use list_my_accounts).",
});

// get_guide topics only GN support sees: Hotglue-era warehouse migrations.
export const SUPPORT_ONLY_GUIDES = Object.freeze(["fivetran_to_hotglue", "scd_to_merge"]);

// Scopes the client server doesn't advertise (they only unlock staff-only commands).
export const SUPPORT_ONLY_SCOPES = Object.freeze(["write:aria_hotglue_sign_in_copy"]);

export function normalizeProfile(value) {
  return value === CLIENT_PROFILE ? CLIENT_PROFILE : SUPPORT_PROFILE;
}

export function isClient(profile) {
  return normalizeProfile(profile) === CLIENT_PROFILE;
}

export function toolInProfile(profile, name) {
  return !isClient(profile) || !Object.hasOwn(STAFF_ONLY_TOOLS, name);
}

export function guideInProfile(profile, topic) {
  return !isClient(profile) || !SUPPORT_ONLY_GUIDES.includes(topic);
}

// Guide passages for one profile: <!-- support -->...<!-- /support --> or <!-- client -->...
// <!-- /client -->, as whole lines (a block) or inside a line. Each profile drops the other's
// passages and keeps its own without the markers.
function passages(tag) {
  return {
    block: new RegExp(`^<!-- ${tag} -->\\n[\\s\\S]*?^<!-- /${tag} -->\\n?`, "gm"),
    inline: new RegExp(`<!-- ${tag} -->[^\\n]*?<!-- /${tag} -->`, "g"),
    markerLine: new RegExp(`^<!-- /?${tag} -->\\n?`, "gm"),
    marker: new RegExp(`<!-- /?${tag} -->`, "g"),
  };
}
const PASSAGES = { support: passages("support"), client: passages("client") };

export function stripGuideForProfile(text, profile) {
  const source = String(text ?? "");
  if (!/<!-- (support|client) -->/.test(source)) return source;
  const keep = PASSAGES[normalizeProfile(profile)];
  const drop = PASSAGES[isClient(profile) ? SUPPORT_PROFILE : CLIENT_PROFILE];
  return source
    .replace(drop.block, "")
    .replace(drop.inline, "")
    .replace(keep.markerLine, "")
    .replace(keep.marker, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
