import { GUIDES } from "./guides-content.js";
import { guideInProfile, stripGuideForProfile } from "./profiles.js";

// get_guide's topics. The general guides ship with this server (guides/*.md, built into
// guides-content.js). A client account's own guides live in GN (GET /accounts/:id/guides) and
// come back only for an account the caller can use, so one client's guidance never reaches
// another client's users.
export const GENERAL_TOPICS = Object.keys(GUIDES);

// The general topics a profile serves (the client server leaves out the support-only ones).
export function generalTopics(profile) {
  return GENERAL_TOPICS.filter((topic) => guideInProfile(profile, topic));
}
export const TOPIC_PATTERN = /^[a-z0-9_]{1,64}$/;

// Names people (and the old skill files) use for the same guides.
const ALIASES = {
  router: "index",
  growth_nirvana: "index",
  topics: "index",
  query: "bundle_query",
  sql: "bundle_query",
  analytics: "bundle_query",
  export: "dataset_export",
  bundle: "dataset_export",
  transforms: "transform_authoring",
  transformation: "transform_authoring",
  dry_run: "transform_authoring",
  report: "report_builder",
  reports: "report_builder",
  report_spec: "report_workflow",
  publish: "report_workflow",
  fivetran_to_hotglue_package: "fivetran_to_hotglue",
  scd: "scd_to_merge",
  connectors: "connections",
  connection: "connections",
  platform_request: "platform_requests",
  platform_api: "platform_requests",
  live_api: "platform_requests",
  restore: "undo",
  members: "team",
  roles: "team",
  organization: "team",
  revert: "undo",
  versions: "undo",
  meta_creative: "meta_creatives",
  debug: "report_debugging",
  report_debug: "report_debugging",
  debug_report: "report_debugging",
  gn_report_debug_playwright: "report_debugging",
  missing_data: "report_debugging",
  package: "packages",
  all_paid_pro: "packages",
  install_all_paid_pro: "packages",
  creatives: "meta_creatives",
  meta_media: "meta_creatives",
};

export function normalizeTopic(raw) {
  let topic = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/^growth_nirvana_(?=.)/, "");
  if (ALIASES[topic]) topic = ALIASES[topic];
  return topic;
}

export function generalGuide(topic, profile) {
  if (!Object.hasOwn(GUIDES, topic) || !guideInProfile(profile, topic)) return null;
  return { topic, ...GUIDES[topic], content: stripGuideForProfile(GUIDES[topic].content, profile) };
}

export function indexText({ account = null, clientGuides = null, clientNote = null, profile } = {}) {
  const lines = [
    "# Growth Nirvana guides",
    "",
    "Call get_guide(topic) before the work a guide covers. General guides:",
    "",
    ...generalTopics(profile).map((topic) => `- ${topic}: ${GUIDES[topic].description}`),
  ];
  if (clientGuides && clientGuides.length > 0) {
    const name = account?.name ? `${account.name} (account ${account.id})` : "this account";
    lines.push(
      "",
      `Guides for ${name}. Read the relevant one before working on this client; pass the same account_id to get_guide:`,
      "",
      ...clientGuides.map((guide) => `- ${guide.topic}: ${guide.description}`),
    );
  } else if (clientNote) {
    lines.push("", clientNote);
  }
  return lines.join("\n");
}

export function unknownTopicMessage(topic, clientTopics = [], profile) {
  const parts = [`There is no guide "${topic}". General topics: index, ${generalTopics(profile).join(", ")}.`];
  if (clientTopics.length > 0) parts.push(`This account's own topics: ${clientTopics.join(", ")}.`);
  else parts.push("A client account's own topics show in get_guide(\"index\", account_id).");
  return parts.join(" ");
}
