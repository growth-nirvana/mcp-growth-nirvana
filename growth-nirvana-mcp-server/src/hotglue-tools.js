// Hotglue connection tools. Spec tools, registered by server.js (registerSpecTools); the shape is
// described in connection-tools.js. Each maps to one hotglue_connector_command command
// (POST /accounts/:account_id/connector_commands/hotglue), with the same scopes.
import { z } from "zod";
import { destructiveAnnotations } from "./tool-common.js";

const hotglueConnectionId = z
  .union([z.string().regex(/^(hotglue_)?\d+$/, "hotglue_{id} or {id}"), z.number().int().positive()])
  .describe("The Hotglue connection: hotglue_{id} or {id} (from list_connectors).");

export const HOTGLUE_TOOLS = [
  {
    name: "delete_hotglue_connection",
    title: "Delete a Hotglue connection",
    description:
      "Growth Nirvana support only: remove a Hotglue connection on Hotglue, then in GN. Not reversible. confirm_name must be its exact name. Its BigQuery data is kept unless drop_bigquery is true. still_read: live datasets or models still read it; show the user the readers and stop. job_running: wait for the job to end. Scope: write:hotglue_connections.",
    annotations: destructiveAnnotations,
    input: {
      connection_id: hotglueConnectionId,
      confirm_name: z.string().min(1),
      drop_bigquery: z.boolean().optional().describe("Also drop its BigQuery data; default false (kept)."),
    },
    request: (args, aid) => ({
      method: "POST",
      path: `/accounts/${aid}/connector_commands/hotglue`,
      body: {
        command: "delete_connection",
        payload: {
          connection_id: String(args.connection_id).replace(/^hotglue_/, ""),
          confirm_name: args.confirm_name,
          drop_bigquery: args.drop_bigquery ?? false,
        },
      },
    }),
  },
];
