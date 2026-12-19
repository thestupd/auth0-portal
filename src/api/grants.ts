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
import { groupRoles } from "../db";
import { audienceOf, PORTAL_APP, PORTAL_PERMISSIONS } from "../shared/permissions";
import type { RolePermission } from "./auth0";
import type { AppEnv } from "./context";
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
