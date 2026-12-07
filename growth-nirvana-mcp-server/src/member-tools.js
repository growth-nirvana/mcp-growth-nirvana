// Client tools for an account's members: list, invite, set role and switches, remove and
// restore. Spec tools, registered by server.js (registerSpecTools); the shape is described in
// connection-tools.js. Routes: /accounts/:account_id/members (growth-nirvana-ui#3882).
import { z } from "zod";
import {
  destructiveAnnotations,
  readAnnotations,
  writeAnnotations,
  writeIdempotentAnnotations,
} from "./tool-common.js";

const memberId = z
  .union([z.string().regex(/^\d+$/, "a numeric member id"), z.number().int().positive()])
  .describe("The member (from list_members).");
const role = z.enum(["admin", "manager", "contributor", "report_viewer", "guest"]);
const switchValue = z.boolean().nullable().optional();
const switches = z
  .object({ connections: switchValue, transformations: switchValue, packages: switchValue })
  .describe("What a manager or contributor may manage: true, false, or null for the role's default (managers on, contributors off).");

const membersPath = (aid, suffix = "") => `/accounts/${aid}/members${suffix}`;
const memberPath = (aid, args, suffix = "") => membersPath(aid, `/${String(args.member_id)}${suffix}`);

export const MEMBER_TOOLS = [
  {
    name: "list_members",
    title: "List members",
    description:
      "The account's members (name, email, role) with their switches (connections, transformations, packages: effective and explicitly set), and pending invitations. include_removed adds removed members. Scope: read:mcp_users.",
    annotations: readAnnotations,
    input: { include_removed: z.boolean().optional() },
    request: (args, aid) => ({
      method: "GET",
      path: membersPath(aid),
      params: { includeRemoved: args.include_removed ? "true" : undefined },
    }),
  },
  {
    name: "invite_member",
    title: "Invite a member",
    description:
      "Invite someone by email at a role no higher than your own; managers and contributors can start with switches (setting them takes an admin). GN sends the invitation email. Scope: write:members.",
    annotations: writeAnnotations,
    input: { email: z.string().email(), role, switches: switches.optional() },
    request: (args, aid) => ({
      method: "POST",
      path: membersPath(aid),
      body: { email: args.email, role: args.role, switches: args.switches },
    }),
  },
  {
    name: "set_member_role",
    title: "Set a member's role",
    description:
      "Change another member's role. Admins and owners; an admin's role takes an owner; nobody changes their own role or an owner's, and nobody is made owner here. Roles without switches clear them. Scope: write:members.",
    annotations: writeIdempotentAnnotations,
    input: { member_id: memberId, role, switches: switches.optional() },
    request: (args, aid) => ({
      method: "PATCH",
      path: memberPath(aid, args, "/role"),
      body: { role: args.role, switches: args.switches },
    }),
  },
  {
    name: "set_member_switches",
    title: "Set a member's switches",
    description:
      "Say what a manager or contributor may manage without changing their role. Switches left out stay. Owners and admins are always on; report viewers and guests can't be turned on. Admins and owners only. Scope: write:members.",
    annotations: writeIdempotentAnnotations,
    input: { member_id: memberId, switches },
    request: (args, aid) => ({ method: "PATCH", path: memberPath(aid, args, "/switches"), body: { switches: args.switches } }),
  },
  {
    name: "remove_member",
    title: "Remove a member",
    description:
      "Remove a member: they lose access at once; restore_member brings them back with their role and switches. Admins and owners; never yourself, an owner only by an owner, and never the last owner. Scope: write:members.",
    annotations: destructiveAnnotations,
    input: { member_id: memberId },
    request: (args, aid) => ({ method: "DELETE", path: memberPath(aid, args) }),
  },
  {
    name: "restore_member",
    title: "Restore a member",
    description: "Bring back a removed member (list_members include_removed) with the role and switches they had. Scope: write:members.",
    annotations: writeIdempotentAnnotations,
    input: { member_id: memberId },
    request: (args, aid) => ({ method: "POST", path: memberPath(aid, args, "/restore"), body: {} }),
  },
];
