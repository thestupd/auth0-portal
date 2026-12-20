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
import { applicationOwners, groupRoles } from "../db";
import { AUDIENCE_PREFIX, audienceOf, P, PORTAL_APP, PORTAL_PERMISSIONS } from "../shared/permissions";
import type { RolePermission } from "./auth0";
import { type AppEnv, can } from "./context";
import { ownerRoleProblem, roleAudiences, ungrantablePortalPermissions } from "./policy";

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

// --- who may give and take away a role ---
//
// A role belongs to the application its permissions come from. Giving it to a group or a user, and
// taking it away, is for people with roles:assign (any role) and for the owner of that application
// (its roles only). An application has one owner. Group owners manage members, never roles. The
// portal's own application has no owner: its roles are administration and stay with roles:assign.

/** "api://grafana" -> "grafana", for messages and the API. */
export const appKeyOf = (audience: string) =>
  audience.startsWith(AUDIENCE_PREFIX) ? audience.slice(AUDIENCE_PREFIX.length) : audience;

/** Whether this application can have an owner: every one but the portal's own. */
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

/** Who is giving or taking away roles: any role (roles:assign), or those of the applications they own. */
export type Assigner = { all: true } | { all: false; owned: ReadonlySet<string> };

/** The caller as someone who assigns roles; 403 for anyone who is neither. */
export async function assignerOf(c: Context<AppEnv>): Promise<Assigner> {
  if (can(c.get("caller"), P.rolesAssign)) return { all: true };
  const keys = await ownedAppKeys(c);
  if (!keys.length)
    throw new HTTPException(403, {
      message: "Only an application's owner, or people with roles:assign, can give or take away roles",
    });
  return { all: false, owned: new Set(keys.map(audienceOf)) };
}

/** Whether this assigner may give and take away a role with these permissions. */
export const assignProblem = (assigner: Assigner, perms: readonly RolePermission[]) =>
  assigner.all ? null : ownerRoleProblem(roleAudiences(perms), assigner.owned);

/** Refuses (403) unless the assigner may give and take away each of these roles. */
export async function assertMayAssign(c: Context<AppEnv>, assigner: Assigner, roleIds: readonly string[]) {
  if (assigner.all) return;
  const auth0 = c.get("auth0");
  for (const id of new Set(roleIds)) {
    // A role deleted in Auth0 has no permissions left: nobody owns it.
    const problem = assignProblem(assigner, await auth0.rolePermissions(id).catch(() => []));
    if (problem) {
      const name = (await auth0.roles()).find((r) => r.id === id)?.name ?? id;
      throw new HTTPException(403, { message: `Role ${name} ${problem.replaceAll(AUDIENCE_PREFIX, "")}` });
    }
  }
}
