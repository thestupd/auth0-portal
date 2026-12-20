/**
 * Nobody passes on portal permissions they do not hold themselves. Granting a role, adding a
 * permission to a role and adding someone to a group can each give the portal's own permissions
 * (users:write, roles:assign, ...); without this check roles:write, roles:assign, groups:write or a
 * group's ownership would each be a way to become administrator. Administrators hold every portal
 * permission, so this never limits them. Service accounts follow the same rule (service-accounts.ts).
 */
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { applicationOwners, groupRoles, roleApplications } from "../db";
import { AUDIENCE_PREFIX, audienceOf, P, PORTAL_APP, PORTAL_PERMISSIONS } from "../shared/permissions";
import type { RolePermission } from "./auth0";
import { type AppEnv, can } from "./context";
import { ungrantablePortalPermissions } from "./policy";

const PORTAL_PERMISSION_VALUES: readonly string[] = PORTAL_PERMISSIONS.map((p) => p.value);

/** The portal API's identifier: the audience of the tokens the portal accepts. */
export const portalAudience = (env: Env) => env.AUTH0_AUDIENCE || audienceOf(PORTAL_APP);

/** Refuses (403) when `granted` includes portal permissions the caller does not hold. */
export function assertMayPassOn(c: Context<AppEnv>, granted: readonly RolePermission[], what: string) {
  const missing = ungrantablePortalPermissions(
    granted,
    portalAudience(c.env),
    PORTAL_PERMISSION_VALUES,
    c.get("caller").permissions,
  );
  if (missing.length)
    throw new HTTPException(403, {
      message: `${what} would give portal permissions you do not hold: ${missing.join(", ")}`,
    });
}

/** Refuses (403) when these roles give portal permissions the caller does not hold. */
export async function assertMayGrantRoles(c: Context<AppEnv>, roleIds: string[], what = "Granting these roles") {
  const ids = [...new Set(roleIds)];
  if (!ids.length) return;
  const auth0 = c.get("auth0");
  const granted = (await Promise.all(ids.map((id) => auth0.rolePermissions(id)))).flat();
  assertMayPassOn(c, granted, what);
}

/** Refuses (403) when membership of this group gives portal permissions the caller does not hold. */
export async function assertMayGrantGroup(c: Context<AppEnv>, groupId: string) {
  const rows = await c
    .get("db")
    .select({ roleId: groupRoles.roleId })
    .from(groupRoles)
    .where(eq(groupRoles.groupId, groupId));
  await assertMayGrantRoles(
    c,
    rows.map((r) => r.roleId),
    "Giving access to this group",
  );
}

// --- applications, their owner and their roles ---
//
// An application has one owner. Without any portal permission the owner may view and edit their
// application, manage its permissions and its roles, and give those roles to groups and users: what
// applications:write allows on every application. A role belongs to an application when it was made
// for it (role_applications) and then holds that application's permissions only; any other role is a
// combination role, managed with roles:write and given with roles:assign. Group owners manage
// members, never roles. The portal's own application has no owner and no application roles: its
// permissions are administration and stay with roles:write and roles:assign.

/** "api://grafana" -> "grafana", for messages and the API. */
export const appKeyOf = (audience: string) =>
  audience.startsWith(AUDIENCE_PREFIX) ? audience.slice(AUDIENCE_PREFIX.length) : audience;

/** Whether this application can have an owner and roles of its own: every one but the portal's. */
export const ownable = (env: Env, appKey: string) =>
  appKey !== PORTAL_APP && audienceOf(appKey) !== portalAudience(env);

/** Keys of the applications the caller owns. Service accounts own none. */
export async function ownedAppKeys(c: Context<AppEnv>): Promise<string[]> {
  const caller = c.get("caller");
  if (caller.service) return [];
  const rows = await c
    .get("db")
    .select({ appKey: applicationOwners.appKey })
    .from(applicationOwners)
    .where(eq(applicationOwners.userId, caller.sub));
  return rows.map((r) => r.appKey).filter((k) => ownable(c.env, k));
}

const owns = async (c: Context<AppEnv>, appKey: string) => (await ownedAppKeys(c)).includes(appKey);

/** An application is readable with applications:read (or write), and by its owner. */
export const viewsApp = async (c: Context<AppEnv>, appKey: string) =>
  can(c.get("caller"), P.applicationsRead) || can(c.get("caller"), P.applicationsWrite) || (await owns(c, appKey));

/** An application, its permissions, its roles and who gets them are managed with applications:write, and by its owner. */
export const managesApp = async (c: Context<AppEnv>, appKey: string) =>
  can(c.get("caller"), P.applicationsWrite) || (await owns(c, appKey));

export async function assertViewsApp(c: Context<AppEnv>, appKey: string) {
  if (!(await viewsApp(c, appKey)))
    throw new HTTPException(403, { message: "You must own this application or hold applications:read to view it" });
}

export async function assertManagesApp(c: Context<AppEnv>, appKey: string) {
  if (!(await managesApp(c, appKey)))
    throw new HTTPException(403, { message: "You must own this application or hold applications:write to manage it" });
}

/** The application a role belongs to, or null for a combination role. */
export async function roleAppKey(c: Context<AppEnv>, roleId: string): Promise<string | null> {
  const row = await c.get("db").query.roleApplications.findFirst({ where: eq(roleApplications.roleId, roleId) });
  return row?.appKey ?? null;
}
