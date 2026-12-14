/**
 * Pushes the D1 view of a user's access into Auth0:
 *
 *   Auth0 roles          = direct grants (user_roles) ∪ roles of every group they belong to
 *   app_metadata.groups  = names of those groups            -> `groups` claim at login
 *   app_metadata.apps    = apps whose `access` permission    -> login is allowed only to these
 *                          one of those roles grants
 *
 * The portal owns every role assignment: a role given to a user outside the
 * portal is removed the next time that user is reconciled.
 * Memberships and direct grants past their expires_at count for nothing.
 */
import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { type Db, groupMembers, groupRoles, groups, userRoles } from "../db";
import { ACCESS_PERMISSION, AUDIENCE_PREFIX } from "../shared/permissions";
import type { Auth0, User } from "./auth0";
import { diffRoles, sameList } from "./policy";

const now = sql`current_timestamp`;
export const activeMember = or(isNull(groupMembers.expiresAt), gt(groupMembers.expiresAt, now));
export const activeGrant = or(isNull(userRoles.expiresAt), gt(userRoles.expiresAt, now));

/** Role id -> app keys whose `access` permission the role grants. Cached per batch. */
export type AccessCache = Map<string, string[]>;

async function appsGrantedBy(auth0: Auth0, roleId: string, cache: AccessCache) {
  let apps = cache.get(roleId);
  if (!apps) {
    apps = (await auth0.rolePermissions(roleId))
      .filter(
        (p) => p.permission_name === ACCESS_PERMISSION && p.resource_server_identifier.startsWith(AUDIENCE_PREFIX),
      )
      .map((p) => p.resource_server_identifier.slice(AUDIENCE_PREFIX.length));
    cache.set(roleId, apps);
  }
  return apps;
}

export async function desiredAccess(db: Db, userId: string) {
  const [direct, viaGroups, memberOf] = await db.batch([
    db
      .select({ roleId: userRoles.roleId })
      .from(userRoles)
      .where(and(eq(userRoles.userId, userId), activeGrant)),
    db
      .select({ roleId: groupRoles.roleId })
      .from(groupRoles)
      .innerJoin(groupMembers, eq(groupMembers.groupId, groupRoles.groupId))
      .where(and(eq(groupMembers.userId, userId), activeMember)),
    db
      .select({ name: groups.name })
      .from(groups)
      .innerJoin(groupMembers, eq(groupMembers.groupId, groups.id))
      .where(and(eq(groupMembers.userId, userId), activeMember))
      .orderBy(asc(groups.name)),
  ]);
  return {
    roleIds: new Set([...direct, ...viaGroups].map((r) => r.roleId)),
    groups: memberOf.map((g) => g.name),
  };
}

export type Plan = {
  userId: string;
  email: string | null;
  add: string[];
  remove: string[];
  groups: string[];
  apps: string[];
  metadataChanged: boolean;
  /** Apps the user would lose; used by the sync safety guard. */
  losesApps: string[];
};

export const planChanges = (p: Plan) => p.add.length > 0 || p.remove.length > 0 || p.metadataChanged;

/** Works out what Auth0 must change for this user, without changing anything. */
export async function planUser(db: Db, auth0: Auth0, userId: string, cache: AccessCache = new Map()): Promise<Plan> {
  const want = await desiredAccess(db, userId);
  const apps = new Set<string>();
  for (const id of want.roleIds) for (const a of await appsGrantedBy(auth0, id, cache)) apps.add(a);
  const appList = [...apps].sort();
  const [user, current]: [User, { id: string }[]] = await Promise.all([auth0.user(userId), auth0.userRoles(userId)]);
  const { add, remove } = diffRoles(
    want.roleIds,
    current.map((r) => r.id),
  );
  const hadApps = user.app_metadata?.apps ?? [];
  return {
    userId,
    email: user.email ?? null,
    add,
    remove,
    groups: want.groups,
    apps: appList,
    metadataChanged: !sameList(user.app_metadata?.groups, want.groups) || !sameList(hadApps, appList),
    losesApps: hadApps.filter((a) => !apps.has(a)),
  };
}

export async function applyPlan(auth0: Auth0, plan: Plan) {
  const path = `users/${encodeURIComponent(plan.userId)}`;
  if (plan.add.length) await auth0.call("POST", `${path}/roles`, { roles: plan.add });
  if (plan.remove.length) await auth0.call("DELETE", `${path}/roles`, { roles: plan.remove });
  if (plan.metadataChanged) await auth0.call("PATCH", path, { app_metadata: { groups: plan.groups, apps: plan.apps } });
}

export async function reconcileUser(db: Db, auth0: Auth0, userId: string, cache: AccessCache = new Map()) {
  const plan = await planUser(db, auth0, userId, cache);
  await applyPlan(auth0, plan);
  return { added: plan.add, removed: plan.remove, groups: plan.groups, apps: plan.apps };
}

/** Reconciles each user once; collects failures instead of stopping at the first. */
export async function reconcileUsers(db: Db, auth0: Auth0, userIds: Iterable<string>, cache: AccessCache = new Map()) {
  const failed: { userId: string; error: string }[] = [];
  for (const id of new Set(userIds)) {
    try {
      await reconcileUser(db, auth0, id, cache);
    } catch (e) {
      failed.push({ userId: id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return failed;
}

export async function groupMemberIds(db: Db, groupId: string) {
  const rows = await db
    .select({ userId: groupMembers.userId })
    .from(groupMembers)
    .where(eq(groupMembers.groupId, groupId));
  return rows.map((r) => r.userId);
}

/** Users holding any of these roles, directly or through a group. */
export async function usersOfRoles(db: Db, roleIds: string[]) {
  if (!roleIds.length) return [];
  const [direct, viaGroups] = await db.batch([
    db.select({ userId: userRoles.userId }).from(userRoles).where(inArray(userRoles.roleId, roleIds)),
    db
      .select({ userId: groupMembers.userId })
      .from(groupMembers)
      .innerJoin(groupRoles, eq(groupRoles.groupId, groupMembers.groupId))
      .where(inArray(groupRoles.roleId, roleIds)),
  ]);
  return [...new Set([...direct, ...viaGroups].map((r) => r.userId))];
}

/** Roles that include any permission of the given API (audience). */
export async function rolesGranting(auth0: Auth0, audience: string) {
  const out: string[] = [];
  for (const r of await auth0.roles()) {
    if ((await auth0.rolePermissions(r.id)).some((p) => p.resource_server_identifier === audience)) out.push(r.id);
  }
  return out;
}
