/**
 * The MCP tools. Each one calls the portal's own HTTP API through `portal`, as the signed-in
 * person, so the API's permission checks and audit log apply exactly as in the web UI.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export type Portal = <T = unknown>(method: string, path: string, body?: unknown) => Promise<T>;

type UserRow = { userId: string; email: string | null };
type GroupRow = { id: string; name: string };
type RoleRow = { id: string; name: string };

const enc = encodeURIComponent;

export function registerTools(server: McpServer, portal: Portal) {
  /** A user id, or an email resolved to exactly one user. */
  async function resolveUser(user: string) {
    if (!user.includes("@") || user.includes("|")) return user;
    const { users } = await portal<{ users: UserRow[] }>("GET", `/users?q=${enc(user)}`);
    const hits = users.filter((u) => u.email?.toLowerCase() === user.toLowerCase());
    if (hits.length === 1) return hits[0].userId;
    if (!hits.length) throw new Error(`No user with email ${user}`);
    throw new Error(`Several accounts use ${user}: ${hits.map((u) => u.userId).join(", ")}. Pass a user id.`);
  }
  /** A group id, or a group name. */
  async function resolveGroup(group: string) {
    const list = await portal<GroupRow[]>("GET", "/groups");
    const g = list.find((x) => x.id === group || x.name === group);
    if (!g) throw new Error(`No group ${group}. Groups: ${list.map((x) => x.name).join(", ") || "none"}`);
    return g.id;
  }
  /** Role ids or names (case-insensitive) to ids. */
  async function resolveRoles(names: string[]) {
    const roles = await portal<RoleRow[]>("GET", "/roles");
    return names.map((n) => {
      const r = roles.find((x) => x.id === n || x.name.toLowerCase() === n.toLowerCase());
      if (!r) throw new Error(`No role ${n}. Roles: ${roles.map((x) => x.name).join(", ")}`);
      return r.id;
    });
  }
  const directRoles = async (id: string) =>
    (await portal<{ directRoleIds: string[] }>("GET", `/users/${enc(id)}`)).directRoleIds;

  const READ = { readOnlyHint: true };
  const WRITE = { readOnlyHint: false, destructiveHint: false };
  const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true };

  function tool<S extends z.ZodRawShape>(
    name: string,
    description: string,
    schema: S,
    annotations: object,
    // biome-ignore lint/suspicious/noExplicitAny: each tool's args are typed by its own schema
    run: (args: any) => Promise<unknown>,
  ) {
    const handler = async (args: unknown) => {
      try {
        const data = await run(args);
        return {
          content: [{ type: "text" as const, text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
        };
      } catch (e) {
        return {
          content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }],
          isError: true,
        };
      }
    };
    // The SDK infers args from `schema`; `run` takes them untyped, so the cast is only at this seam.
    server.registerTool(name, { description, inputSchema: schema, annotations }, handler as never);
  }

  const userArg = z.string().describe("Auth0 user id (e.g. google-oauth2|123) or email");
  const groupArg = z.string().describe("Group name or id");
  const rolesArg = z.array(z.string()).describe("Role names or ids");
  const dateArg = z.string().describe("End date, YYYY-MM-DD or ISO date-time; omit for no end");

  tool("whoami", "Who you are signed in as, your portal permissions, groups, roles and apps.", {}, READ, async () => {
    const me = await portal<{
      userId: string;
      email: string;
      portalPermissions: string[];
      groups: unknown;
      roles: { name: string }[];
      apps: string[];
      ownedApps: string[];
    }>("GET", "/me");
    return {
      userId: me.userId,
      email: me.email,
      portalPermissions: me.portalPermissions,
      groups: me.groups,
      roles: me.roles.map((r) => r.name),
      apps: me.apps,
      ownedApplications: me.ownedApps,
    };
  });

  tool(
    "find_users",
    "Search users by name or email (empty query lists users).",
    { q: z.string().default(""), page: z.number().int().min(0).default(0) },
    READ,
    ({ q, page }) => portal("GET", `/users?q=${enc(q)}&page=${page}`),
  );

  tool(
    "get_user",
    "A user's access: roles (direct and via groups), groups, apps, permissions, sign-in methods.",
    { user: userArg },
    READ,
    async ({ user }) => portal("GET", `/users/${enc(await resolveUser(user))}`),
  );

  tool(
    "grant_roles",
    "Give a user roles directly (keeps their other direct roles).",
    { user: userArg, roles: rolesArg.min(1), expiresAt: dateArg.optional() },
    WRITE,
    async ({ user, roles, expiresAt }) => {
      const id = await resolveUser(user);
      const add = await resolveRoles(roles);
      const expires = Object.fromEntries(add.map((r) => [r, expiresAt ?? null]));
      const after = await portal<{ roles: unknown }>("PUT", `/users/${enc(id)}/roles`, {
        roleIds: [...new Set([...(await directRoles(id)), ...add])],
        expires,
      });
      return { userId: id, roles: after.roles };
    },
  );

  tool(
    "revoke_roles",
    "Remove direct roles from a user (roles they get through a group stay).",
    { user: userArg, roles: rolesArg.min(1) },
    DESTRUCTIVE,
    async ({ user, roles }) => {
      const id = await resolveUser(user);
      const drop = new Set(await resolveRoles(roles));
      const after = await portal<{ roles: unknown }>("PUT", `/users/${enc(id)}/roles`, {
        roleIds: (await directRoles(id)).filter((r) => !drop.has(r)),
      });
      return { userId: id, roles: after.roles };
    },
  );

  tool(
    "set_blocked",
    "Block or unblock a user's sign-in.",
    { user: userArg, blocked: z.boolean() },
    DESTRUCTIVE,
    async ({ user, blocked }) => {
      const id = await resolveUser(user);
      const u = await portal<{ blocked: boolean }>("PATCH", `/users/${enc(id)}`, { blocked });
      return { userId: id, blocked: u.blocked };
    },
  );

  tool(
    "offboard_user",
    "Offboard a user: block, remove every group membership and direct role.",
    { user: userArg },
    DESTRUCTIVE,
    async ({ user }) => portal("POST", `/users/${enc(await resolveUser(user))}/offboard`),
  );

  tool("sync_user", "Re-apply a user's portal access to Auth0 now.", { user: userArg }, WRITE, async ({ user }) =>
    portal("POST", `/users/${enc(await resolveUser(user))}/sync`),
  );

  tool("list_groups", "Groups you can see, with member counts.", {}, READ, () => portal("GET", "/groups"));

  tool("get_group", "A group's members, invites and roles.", { group: groupArg }, READ, async ({ group }) =>
    portal("GET", `/groups/${enc(await resolveGroup(group))}`),
  );

  tool(
    "create_group",
    "Create a group.",
    { name: z.string().describe("lowercase-slug"), description: z.string().optional() },
    WRITE,
    ({ name, description }) => portal("POST", "/groups", { name, description }),
  );

  tool(
    "add_group_member",
    "Add a person to a group by email (invites them if they have no verified account yet).",
    { group: groupArg, email: z.string().email(), isOwner: z.boolean().default(false), expiresAt: dateArg.optional() },
    WRITE,
    async ({ group, email, isOwner, expiresAt }) =>
      portal("POST", `/groups/${enc(await resolveGroup(group))}/members`, { email, isOwner, expiresAt }),
  );

  tool(
    "update_group_member",
    "Change a member's owner flag or end date.",
    {
      group: groupArg,
      user: userArg,
      isOwner: z.boolean().optional(),
      expiresAt: z.string().nullable().optional().describe("New end date, or null for none"),
    },
    WRITE,
    async ({ group, user, isOwner, expiresAt }) =>
      portal("PATCH", `/groups/${enc(await resolveGroup(group))}/members/${enc(await resolveUser(user))}`, {
        isOwner,
        expiresAt,
      }),
  );

  tool(
    "remove_group_member",
    "Remove a member from a group.",
    { group: groupArg, user: userArg },
    DESTRUCTIVE,
    async ({ group, user }) =>
      portal("DELETE", `/groups/${enc(await resolveGroup(group))}/members/${enc(await resolveUser(user))}`),
  );

  tool(
    "cancel_invite",
    "Cancel a pending group invite.",
    { group: groupArg, email: z.string().email() },
    DESTRUCTIVE,
    async ({ group, email }) =>
      portal("DELETE", `/groups/${enc(await resolveGroup(group))}/invites/${enc(email.toLowerCase())}`),
  );

  tool(
    "set_group_roles",
    "Replace the roles a group grants its members ([] removes all).",
    { group: groupArg, roles: rolesArg },
    DESTRUCTIVE,
    async ({ group, roles }) =>
      portal("PUT", `/groups/${enc(await resolveGroup(group))}/roles`, { roleIds: await resolveRoles(roles) }),
  );

  const appArg = z
    .string()
    .optional()
    .describe("Application key when the role is that application's own role: its owner needs no roles:* permission");
  /** Where a role is managed from: under its application (owner or applications:write), or under Roles. */
  async function rolePath(role: string, application?: string) {
    if (!application) return `/roles/${enc((await resolveRoles([role]))[0])}`;
    const roles = await portal<RoleRow[]>("GET", `/applications/${enc(application)}/roles`);
    const r = roles.find((x) => x.id === role || x.name.toLowerCase() === role.toLowerCase());
    if (!r)
      throw new Error(`No role ${role} in ${application}. Roles: ${roles.map((x) => x.name).join(", ") || "none"}`);
    return `/applications/${enc(application)}/roles/${enc(r.id)}`;
  }
  /** A group for a role assignment: any group, also one the caller cannot open. */
  async function assignableGroup(group: string, application?: string) {
    const list = await portal<GroupRow[]>(
      "GET",
      application ? `/applications/${enc(application)}/assignable-groups` : "/groups/names",
    );
    const g = list.find((x) => x.id === group || x.name === group);
    if (!g) throw new Error(`No group ${group}. Groups: ${list.map((x) => x.name).join(", ") || "none"}`);
    return g.id;
  }

  tool(
    "give_role",
    "Give one role to a group (every member gets it) or directly to a person by email. Needs roles:assign, or pass `application` to give one of an application's own roles as its owner.",
    {
      role: z.string().describe("Role name or id"),
      application: appArg,
      group: groupArg.optional(),
      email: z.string().email().optional().describe("The person, instead of a group"),
      expiresAt: dateArg.optional().describe("End date for a person; groups have none"),
    },
    WRITE,
    async ({ role, application, group, email, expiresAt }) => {
      if (Boolean(group) === Boolean(email)) throw new Error("Pass either group or email");
      const path = `${await rolePath(role, application)}/assignments`;
      return group
        ? portal("POST", path, { groupId: await assignableGroup(group, application) })
        : portal("POST", path, { email, expiresAt });
    },
  );

  tool(
    "take_role",
    "Take one role away from a group, or a direct role from a user (by user id when you cannot search users).",
    {
      role: z.string().describe("Role name or id"),
      application: appArg,
      group: groupArg.optional(),
      user: userArg.optional(),
    },
    DESTRUCTIVE,
    async ({ role, application, group, user }) => {
      if (Boolean(group) === Boolean(user)) throw new Error("Pass either group or user");
      const path = `${await rolePath(role, application)}/assignments`;
      return group
        ? portal("DELETE", `${path}?groupId=${enc(await assignableGroup(group, application))}`)
        : portal("DELETE", `${path}?userId=${enc(await resolveUser(user))}`);
    },
  );

  tool(
    "list_roles",
    "All roles, with the application each belongs to (null: a combination role). An application's own roles: GET /applications/{key}/roles.",
    {},
    READ,
    () => portal("GET", "/roles"),
  );

  tool("list_applications", "Applications and their permissions.", {}, READ, () => portal("GET", "/applications"));

  tool(
    "set_application_owner",
    "Set the one owner of an application (replacing the current one), or remove the owner. The owner manages the application, its permissions and roles, and gives those roles to groups and users. Needs applications:write.",
    {
      application: z.string().describe("Application key, e.g. grafana"),
      email: z.string().email().nullable().describe("The new owner's email, or null to remove the owner"),
    },
    DESTRUCTIVE,
    ({ application, email }) =>
      email
        ? portal("PUT", `/applications/${enc(application)}/owner`, { email })
        : portal("DELETE", `/applications/${enc(application)}/owner`),
  );

  tool(
    "audit_log",
    "Recent audit entries, newest first (50 per page).",
    {
      targetType: z.enum(["user", "group", "role", "application"]).optional(),
      target: z.string().optional().describe("Target id, or a user email"),
      page: z.number().int().min(0).default(0),
    },
    READ,
    async ({ targetType, target, page }) => {
      const id = target && targetType === "user" ? await resolveUser(target) : target;
      const qs = new URLSearchParams({
        page: String(page),
        ...(targetType ? { targetType } : {}),
        ...(id ? { targetId: id } : {}),
      });
      return portal("GET", `/audit?${qs}`);
    },
  );

  tool(
    "run_sync",
    "Run the full drift sync now (as the nightly job does).",
    { force: z.boolean().default(false).describe("Override the mass-removal guard") },
    DESTRUCTIVE,
    ({ force }) => portal("POST", "/sync", { force }),
  );

  tool(
    "api_request",
    "Call any portal API route not covered above, e.g. PATCH /roles/{id}. Path is relative to /api.",
    {
      method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
      path: z.string().startsWith("/"),
      body: z.record(z.string(), z.unknown()).optional(),
    },
    DESTRUCTIVE,
    ({ method, path, body }) => portal(method, path, body),
  );
}
