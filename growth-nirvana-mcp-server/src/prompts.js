import { z } from "zod";
import { GUIDES } from "./guides-content.js";

// MCP prompts: the Growth Nirvana workflows as slash commands. Each one expands to short
// instructions that send Claude to get_guide(topic), so the steps live in one place (guides/*.md)
// and reach every client with no install.

const ACCOUNT = z
  .string()
  .optional()
  .describe("The Growth Nirvana account: its id or name. Left out, Claude asks when you have several.");

const optional = (description) => z.string().optional().describe(description);

export const PROMPTS = [
  {
    name: "find-client-data",
    title: "Find a client's data",
    topic: "discover",
    description: "Find a client's dataset and what's in it: tables, channels, dates covered and caveats.",
    args: {
      account: ACCOUNT,
      client: optional("The client, brand or dataset to look for, for example Acme or All Paid Pro."),
    },
    task: (a) =>
      `Find ${a.client ? `the data for "${a.client}"` : "the client's data"} in Growth Nirvana: the dataset, its main tables, the channels and dates they cover, and the caveats. End with the dataset id and BigQuery dataset name to use next.`,
  },
  {
    name: "weekly-paid-media-report",
    title: "Weekly paid media report",
    topic: "report_builder",
    description: "Build a client's weekly paid media report: channel scorecard, top campaigns, funnel and pacing, with a short narrative and recommendations.",
    args: {
      account: ACCOUNT,
      dataset: optional("The dataset id or name. Left out, Claude finds it."),
      start_date: optional("First day, YYYY-MM-DD. Default: 7 days before end_date."),
      end_date: optional("Last day, YYYY-MM-DD. Default: yesterday."),
      format: optional("deck, document, artifact or inline. Default: Claude asks."),
    },
    task: (a) => {
      const range =
        a.start_date || a.end_date
          ? `from ${a.start_date ?? "7 days before the end date"} to ${a.end_date ?? "yesterday"}`
          : "for the 7 days ending yesterday";
      return `Build the weekly paid media report ${range}${a.format ? ` as a ${a.format}` : ""}. Compare with the 7 days before.`;
    },
  },
  {
    name: "connect-a-source",
    title: "Connect a source",
    topic: "connections",
    description: "Connect a source (Google Ads, Meta Ads, GA4, LinkedIn Ads, TikTok Ads, Microsoft Ads, HubSpot, Google Sheets and others) to BigQuery, or sign an existing connection in again.",
    args: {
      account: ACCOUNT,
      source: optional("The source, for example Google Ads or HubSpot."),
    },
    task: (a) =>
      `Connect ${a.source ?? "a source"} to BigQuery for this account. First check whether a connection for it already exists (list_connections): if it does and its sign-in expired, sign it in again instead of creating another.`,
  },
  {
    name: "add-a-transformation",
    title: "Add a transformation",
    topic: "transform_authoring",
    description: "Write or change a dataset's SQL model (a new metric, dimension or mart), dry-run it and save it with your yes.",
    args: {
      account: ACCOUNT,
      dataset: optional("The dataset id or name."),
      change: optional("What to add or change, for example add CPM to combined_report_ff."),
    },
    task: (a) =>
      `${a.change ? `Make this change to the dataset's models: ${a.change}.` : "Add or change one of the dataset's transformation models."} Draft the SQL, dry-run it until it passes, show the diff, and save it only with the user's explicit yes.`,
  },
  {
    name: "install-all-paid-pro",
    title: "Install All Paid Pro",
    topic: "packages",
    description: "Install the All Paid Pro paid media reporting package on a connector, or upgrade, roll back or uninstall it.",
    args: {
      account: ACCOUNT,
      connector: optional("The connector it reports on, for example hotglue_1795. Left out, Claude lists them."),
      dataset_name: optional("The new dataset's display name."),
    },
    task: (a) =>
      `Install All Paid Pro${a.connector ? ` on connector ${a.connector}` : ""}${a.dataset_name ? ` as "${a.dataset_name}"` : ""}. Check it isn't installed already, show the plan, install only with the user's explicit yes, then follow the install until it finishes.`,
  },
  {
    name: "undo-a-change",
    title: "Undo a change",
    topic: "undo",
    description: "Find what changed and put it back: a connection, transformation model, package, report spec, dataset, account or member.",
    args: {
      account: ACCOUNT,
      what: optional("What to undo, for example the change to combined_report yesterday, or the deleted Meta connection."),
    },
    task: (a) =>
      `Undo ${a.what ? `this: ${a.what}` : "a change"}. Read the history first, show the user exactly which version or deleted item you'll bring back and what it changes, and revert or restore only with their explicit yes.`,
  },
  {
    name: "manage-team",
    title: "Manage team",
    topic: "team",
    description: "See and change who can use an account: invite, change roles and switches, remove or restore members, and create, rename or archive accounts.",
    args: {
      account: ACCOUNT,
      request: optional("What to do, for example invite jane@example.com as a manager."),
    },
    task: (a) =>
      `${a.request ? `Do this: ${a.request}.` : "Show the account's members, roles and pending invitations."} Show the plan and make any change only with the user's explicit yes.`,
  },
  {
    name: "debug-a-report",
    title: "Debug a report",
    topic: "report_debugging",
    description: "A report is missing data or shows wrong numbers: trace it through the connector, syncs, warehouse and live platform API, and fix it.",
    args: {
      account: ACCOUNT,
      report: optional("The report's link or name."),
      platform: optional("The platform or section that looks wrong, for example Microsoft Ads."),
      symptom: optional("What looks wrong, for example no data since October 20."),
    },
    task: (a) => {
      const parts = ["Find out why a report is missing data or showing wrong numbers, and fix it."];
      if (a.report) parts.push(`Report: ${a.report}.`);
      if (a.platform) parts.push(`Platform: ${a.platform}.`);
      if (a.symptom) parts.push(`Symptom: ${a.symptom}.`);
      return parts.join(" ");
    },
  },
];

for (const prompt of PROMPTS) {
  if (!Object.hasOwn(GUIDES, prompt.topic)) throw new Error(`prompt ${prompt.name}: no guide ${prompt.topic}`);
}

export function promptText(prompt, args = {}) {
  const clean = Object.fromEntries(
    Object.entries(args).map(([key, value]) => [key, typeof value === "string" ? value.trim() : value]).filter(([, value]) => value),
  );
  const lines = [`Growth Nirvana: ${prompt.title}.`, "", prompt.task(clean), ""];
  lines.push(
    clean.account
      ? `Account: ${clean.account}. If that is a name, find its id with list_my_accounts; pass the id as account_id on every call.`
      : "Account: call list_my_accounts; if there is more than one and the user hasn't said which, ask. Never guess. Pass its id as account_id on every call.",
  );
  if (clean.dataset) lines.push(`Dataset: ${clean.dataset}.`);
  lines.push(
    "",
    `Before anything else, call get_guide("${prompt.topic}", account_id) and follow it step by step. Then call get_guide("index", account_id): if this account has its own guides, read the ones that fit this task; they take precedence for this client.`,
    "Ask only for what you still need. Anything that changes something needs the user's explicit yes first.",
  );
  return lines.join("\n");
}

export function registerPrompts(server) {
  for (const prompt of PROMPTS) {
    server.registerPrompt(
      prompt.name,
      { title: prompt.title, description: prompt.description, argsSchema: prompt.args },
      async (args) => ({
        description: prompt.description,
        messages: [{ role: "user", content: { type: "text", text: promptText(prompt, args) } }],
      }),
    );
  }
}
