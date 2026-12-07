---
title: Organizations, accounts and members
description: See the organization, create, rename and archive accounts, and invite, change, remove and restore members with their roles and switches.
---

# Organizations, accounts and members

## Rules

- **Show the plan, get a yes.** Inviting, changing a role or switches, removing a member, creating, renaming or archiving an account: say exactly what will change and wait for the user's explicit yes.
- Say which organization and account you used. Never guess an email, member id or account name; read them from `list_members` / `get_my_organization`.
- A refusal (`not_allowed`) says who can. Pass it on; don't retry.

## Organization and accounts

- `get_my_organization`: the user's organization, their organization role (owner, admin or none), whether they can add accounts, and its accounts with the user's role in each. Several organizations: the error lists them; use `get_organization(organization_id)`.
- `create_account(organization_id, name, gcp_dataset_location: US | EU)`: organization owners and admins. The caller becomes its owner; the BigQuery dataset is set up in the background (`get_my_organization` shows it completed). The same name again returns the existing account.
- `rename_account(account_id, name)`: account admins and owners.
- `archive_account(account_id, confirm_name)`: account owners; `confirm_name` is the exact name. Refused while the account still has connections, API keys, report templates or anything else archiving would remove for good; the error lists them. `restore_account` brings it back within 30 days.

## Roles

Highest first: `owner`, `admin`, `manager`, `contributor`, `report_viewer`, `guest`. Owners and admins manage members (an admin's role and owners take an owner) and always have every switch on; owners alone archive the account. What managers and contributors may manage follows their switches. Report viewers and guests can't be given switches.

## Switches

Per member, for managers and contributors only: `connections`, `transformations`, `packages`, each `true`, `false` or `null` (back to the role's default: managers on, contributors off). Owners and admins are always on; report viewers and guests can't be turned on. `list_members` shows each member's effective and explicitly set switches.

## Members

- `list_members(account_id, include_removed?)`: members, roles, switches and pending invitations.
- `invite_member(account_id, email, role, switches?)`: at a role no higher than your own; GN sends the invitation email. Setting switches takes an admin.
- `set_member_role(account_id, member_id, role, switches?)`: admins and owners; an admin's role takes an owner; nobody changes their own role or an owner's, and nobody is made owner here. Roles without switches clear them.
- `set_member_switches(account_id, member_id, switches)`: admins and owners; switches left out stay.
- `remove_member(account_id, member_id)`: access ends at once. Admins and owners; never yourself, an owner only by an owner, never the last owner. `restore_member` brings them back with their role and switches.

Scopes: `read:accounts` (organizations), `write:accounts` (create, rename, archive, restore accounts), `read:mcp_users` (list members), `write:members` (member changes).
