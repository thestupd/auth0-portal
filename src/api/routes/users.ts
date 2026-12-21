import { and, asc, eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { accessRequests, applicationOwners, groupMembers, groupRoles, groups, invites, userRoles } from "../../db";
import { P } from "../../shared/permissions";
import { audit } from "../audit";
import type { LogEvent, User } from "../auth0";
import { type AppEnv, requirePermission } from "../context";
import { assertMayGrantRoles } from "../grants";
import { LinkError, linkAccounts } from "../linking";
import { type ActivationRules, activationState, parseExpiry } from "../policy";
import { activationRules } from "../portal-settings";
import { activeMember, reconcileUser, usersOfRoles } from "../reconcile";
import { ADMIN_ROLE } from "../role-ops";
import { bad, bool, jsonBody, str, strList } from "../validate";

const route = new Hono<AppEnv>();

const stateOf = (u: User, rules: ActivationRules) =>
  activationState(
    { activated: u.app_metadata?.activated, createdAt: u.created_at, email: u.email, emailVerified: u.email_verified },
    rules,
  );

route.get("/", requirePermission(P.usersRead), async (c) => {
  const q = c.req.query("q") ?? "";
  const page = Math.max(0, Number(c.req.query("page") ?? 0) || 0);
  const rules = await activationRules(c.get("db"));
  // ?pending=1: accounts that may be waiting for approval (the page still says which really are).
  const pending = c.req.query("pending") === "1" && Boolean(rules.since);
  const res = await c.get("auth0").searchUsers(q, page, { undecidedSince: pending ? rules.since : null });
  return c.json({
    total: res.total,
    page,
    /** Whether new accounts need approval: the list then shows who waits. */
    activationRequired: Boolean(rules.since),
    users: res.users.map((u) => ({
      activation: stateOf(u, rules),
      userId: u.user_id,
      email: u.email ?? null,
      name: u.name ?? null,
      picture: u.picture ?? null,
      blocked: Boolean(u.blocked),
      lastLogin: u.last_login ?? null,
      groups: u.app_metadata?.groups ?? [],
    })),
  });
});

/**
 * Full access picture for one user: profile, groups, direct and effective roles, permissions.
 * `full: false` (the caller's own /me) skips what only the admin user page shows, the effective
 * permissions and other accounts with the same email: two Auth0 calls less on every page load.
 */
export async function userAccess(c: Context<AppEnv>, userId: string, { full = true } = {}) {
  const auth0 = c.get("auth0");
  const db = c.get("db");
  const [[memberOf, direct, viaGroups], user, roles, perms] = await Promise.all([
    db.batch([
      db
        .select({
          id: groups.id,
          name: groups.name,
          isOwner: groupMembers.isOwner,
          expiresAt: groupMembers.expiresAt,
        })
        .from(groups)
        .innerJoin(groupMembers, eq(groupMembers.groupId, groups.id))
        .where(eq(groupMembers.userId, userId))
        .orderBy(asc(groups.name)),
      db
        .select({ roleId: userRoles.roleId, expiresAt: userRoles.expiresAt })
        .from(userRoles)
        .where(eq(userRoles.userId, userId)),
      db
        .select({ roleId: groupRoles.roleId, group: groups.name })
        .from(groupRoles)
        .innerJoin(groupMembers, eq(groupMembers.groupId, groupRoles.groupId))
        .innerJoin(groups, eq(groups.id, groupRoles.groupId))
        .where(and(eq(groupMembers.userId, userId), activeMember)),
    ]),
    auth0.user(userId),
    auth0.userRoles(userId),
    full ? auth0.userPermissions(userId) : Promise.resolve([]),
  ]);
  // Other accounts with this email: candidates for linking (never shown as linkable unless verified).
  const sameEmail =
    full && user.email
      ? (await auth0.usersByEmail(user.email))
          .filter((u) => u.user_id !== user.user_id)
          .map((u) => ({
            userId: u.user_id,
            connection: u.identities?.[0]?.connection ?? null,
            emailVerified: Boolean(u.email_verified),
            blocked: Boolean(u.blocked),
            lastLogin: u.last_login ?? null,
            createdAt: u.created_at ?? null,
            linkedMethods: u.identities?.length ?? 1,
          }))
      : [];
  const directIds = new Set(direct.map((r) => r.roleId));
  return {
    userId: user.user_id,
    email: user.email ?? null,
    name: user.name ?? null,
    picture: user.picture ?? null,
    blocked: Boolean(user.blocked),
    /** "active", "pending" (waits for approval) or "deactivated"; always "active" while approval is off. */
    activation: stateOf(user, await activationRules(db)),
    lastLogin: user.last_login ?? null,
    createdAt: user.created_at ?? null,
    connection: user.identities?.[0]?.connection ?? null,
    emailVerified: Boolean(user.email_verified),
    // Sign-in methods; the first is the account's own and cannot be unlinked.
    identities: (user.identities ?? []).map((i, n) => ({
      provider: i.provider,
      providerUserId: i.user_id,
      connection: i.connection,
      email: n === 0 ? (user.email ?? null) : (i.profileData?.email ?? null),
      primary: n === 0,
    })),
    sameEmail,
    groups: memberOf,
    apps: user.app_metadata?.apps ?? [],
    roles: roles
      .map((r) => ({
        id: r.id,
        name: r.name,
        direct: directIds.has(r.id),
        viaGroups: viaGroups.filter((g) => g.roleId === r.id).map((g) => g.group),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    directRoleIds: [...directIds],
    directRoles: direct,
    permissions: perms
      .map((p) => ({ app: p.resource_server_identifier.replace(/^api:\/\//, ""), value: p.permission_name }))
      .sort((a, b) => `${a.app}/${a.value}`.localeCompare(`${b.app}/${b.value}`)),
  };
}

route.get("/:id", requirePermission(P.usersRead), async (c) => c.json(await userAccess(c, c.req.param("id"))));

/**
 * Activates or deactivates an account (body: { active }). Only means something while the portal's
 * settings require approval: a deactivated account cannot sign in anywhere (src/api/activation.ts).
 */
route.put("/:id/activation", requirePermission(P.usersWrite), async (c) => {
  const id = c.req.param("id");
  const active = bool(await jsonBody(c), "active") ?? bad("active is required");
  if (!active && id === c.get("caller").sub) bad("You cannot deactivate yourself");
  if (!(await activationRules(c.get("db"))).since)
    bad("Accounts need no approval: turn that on in Settings first, or block the user instead");
  // Auth0 merges app_metadata, so groups and apps stay as they are.
  await c.get("auth0").call("PATCH", `users/${encodeURIComponent(id)}`, { app_metadata: { activated: active } });
  // Deactivating also signs them out, so sessions and refresh tokens they already have stop working.
  const problems = active ? [] : await c.get("auth0").revokeSessions(id);
  await audit(c, active ? "user.activate" : "user.deactivate", "user", id, problems.length ? { problems } : undefined);
  return c.json(await userAccess(c, id));
});

route.patch("/:id", requirePermission(P.usersWrite), async (c) => {
  const id = c.req.param("id");
  const blocked = bool(await jsonBody(c), "blocked") ?? bad("blocked is required");
  if (blocked && id === c.get("caller").sub) bad("You cannot block yourself");
  await c.get("auth0").call("PATCH", `users/${encodeURIComponent(id)}`, { blocked });
  await audit(c, blocked ? "user.block" : "user.unblock", "user", id);
  return c.json(await userAccess(c, id));
});

/**
 * Replaces the user's direct role grants (group roles are unaffected).
 * Body: { roleIds: string[], expires?: { [roleId]: "2027-01-31" | ISO date-time | null } }.
 * A role kept without an `expires` entry keeps its current end date.
 */
route.put("/:id/roles", requirePermission(P.rolesAssign), async (c) => {
  const id = c.req.param("id");
  const body = await jsonBody(c);
  const roleIds = strList(body, "roleIds") ?? bad("roleIds is required");
  const expires = (body.expires ?? {}) as Record<string, unknown>;
  if (typeof expires !== "object" || Array.isArray(expires)) bad("expires must be an object");
  const auth0 = c.get("auth0");
  const db = c.get("db");
  await auth0.user(id); // 404s for unknown users
  const known = new Set((await auth0.roles()).map((r) => r.id));
  for (const r of roleIds) if (!known.has(r)) bad(`Unknown role ${r}`);

  const rows = await db.select().from(userRoles).where(eq(userRoles.userId, id));
  const before = rows.map((r) => r.roleId);
  const prevExpiry = new Map(rows.map((r) => [r.roleId, r.expiresAt]));
  const expiryOf = (roleId: string) => {
    if (!(roleId in expires)) return prevExpiry.get(roleId) ?? null;
    try {
      return parseExpiry(expires[roleId]);
    } catch (e) {
      return bad(`End date ${(e as Error).message}`);
    }
  };
  const next = roleIds.map((roleId) => ({ userId: id, roleId, expiresAt: expiryOf(roleId) }));
  // New grants, and existing ones made to last longer, may only pass on portal permissions the caller holds.
  const longer = (roleId: string, to: string | null) => {
    const from = prevExpiry.get(roleId) ?? null;
    return from !== null && (to === null || to > from);
  };
  await assertMayGrantRoles(
    c,
    next.filter((v) => !before.includes(v.roleId) || longer(v.roleId, v.expiresAt)).map((v) => v.roleId),
  );
  await db.batch([
    db.delete(userRoles).where(eq(userRoles.userId, id)),
    ...next.map((v) => db.insert(userRoles).values(v)),
  ]);
  await reconcileUser(db, auth0, id);
  await audit(c, "user.roles.set", "user", id, {
    added: roleIds.filter((r) => !before.includes(r)),
    removed: before.filter((r) => !roleIds.includes(r)),
    expires: Object.fromEntries(next.filter((v) => v.expiresAt).map((v) => [v.roleId, v.expiresAt])),
  });
  return c.json(await userAccess(c, id));
});

/**
 * Links another account with the same email into this one (this one stays). The other account's
 * groups and direct roles move here; the other account stops existing as a separate user.
 * Body: { userId: string }.
 */
route.post("/:id/link", requirePermission(P.usersWrite, P.rolesAssign), async (c) => {
  const id = c.req.param("id");
  const other = str(await jsonBody(c), "userId", { required: true, max: 300 }) as string;
  const caller = c.get("caller").sub;
  if (other === caller) bad("You cannot link your own account into another one. Link the other account into yours.");
  try {
    const { secondary, connection, moved } = await linkAccounts(c.get("db"), c.get("auth0"), id, other);
    await audit(c, "user.link", "user", id, {
      linked: other,
      email: secondary.email ?? null,
      connection,
      movedGroups: moved.groups,
      movedRoles: moved.roles,
    });
  } catch (e) {
    if (e instanceof LinkError) bad(e.message);
    throw e;
  }
  return c.json(await userAccess(c, id));
});

/** Splits a linked sign-in method back out into a separate, empty account (no groups, no roles). */
route.delete("/:id/identities/:provider/:providerUserId", requirePermission(P.usersWrite), async (c) => {
  const id = c.req.param("id");
  const provider = c.req.param("provider");
  const providerUserId = c.req.param("providerUserId");
  const auth0 = c.get("auth0");
  const user = await auth0.user(id);
  const idx = (user.identities ?? []).findIndex((i) => i.provider === provider && i.user_id === providerUserId);
  if (idx < 0) bad("That sign-in method is not linked to this account");
  if (idx === 0) bad("The account's own sign-in method cannot be unlinked");
  await auth0.unlinkIdentity(id, provider, providerUserId);
  await audit(c, "user.unlink", "user", id, {
    unlinked: `${provider}|${providerUserId}`,
    connection: user.identities?.[idx]?.connection ?? null,
  });
  return c.json(await userAccess(c, id));
});

/** Re-applies the portal's view of this user to Auth0 (e.g. after a failed sync). */
route.post("/:id/sync", requirePermission(P.rolesAssign), async (c) => {
  const id = c.req.param("id");
  const result = await reconcileUser(c.get("db"), c.get("auth0"), id);
  await audit(c, "user.sync", "user", id, result);
  return c.json(await userAccess(c, id));
});

/**
 * Offboarding in one step: removes every group membership, direct role, application
 * ownership and pending invite, syncs Auth0 (no roles, no apps), blocks the account and signs it out of
 * every session. Each step's outcome is returned and audited.
 */
route.post("/:id/offboard", requirePermission(P.usersWrite, P.rolesAssign), async (c) => {
  const id = c.req.param("id");
  if (id === c.get("caller").sub) bad("You cannot offboard yourself");
  const db = c.get("db");
  const auth0 = c.get("auth0");
  const user = await auth0.user(id);

  const admin = (await auth0.roles()).find((r) => r.name === ADMIN_ROLE);
  if (admin) {
    const admins = await usersOfRoles(db, [admin.id]);
    if (admins.includes(id) && admins.length === 1)
      bad("This is the only administrator. Make someone else administrator first.");
  }

  const [memberships, grants, owned] = await db.batch([
    db.delete(groupMembers).where(eq(groupMembers.userId, id)).returning({ groupId: groupMembers.groupId }),
    db.delete(userRoles).where(eq(userRoles.userId, id)).returning({ roleId: userRoles.roleId }),
    db
      .delete(applicationOwners)
      .where(eq(applicationOwners.userId, id))
      .returning({ appKey: applicationOwners.appKey }),
    // What they asked for and never got an answer to.
    db.delete(accessRequests).where(and(eq(accessRequests.requesterId, id), eq(accessRequests.status, "pending"))),
  ]);
  const invited = user.email
    ? await db
        .delete(invites)
        .where(eq(invites.email, user.email.toLowerCase()))
        .returning({ groupId: invites.groupId })
    : [];
  const problems: string[] = [];
  try {
    await reconcileUser(db, auth0, id);
  } catch (e) {
    problems.push(`Auth0 sync: ${(e as Error).message}`);
  }
  try {
    await auth0.call("PATCH", `users/${encodeURIComponent(id)}`, { blocked: true });
  } catch (e) {
    problems.push(`Block: ${(e as Error).message}`);
  }
  problems.push(...(await auth0.revokeSessions(id)));
  await audit(c, "user.offboard", "user", id, {
    email: user.email ?? null,
    groups: memberships.map((m) => m.groupId),
    roles: grants.map((g) => g.roleId),
    ownedApplications: owned.map((o) => o.appKey),
    invites: invited.length,
    problems,
  });
  return c.json({
    removedGroups: memberships.length,
    removedRoles: grants.length,
    removedInvites: invited.length,
    problems,
    user: await userAccess(c, id),
  });
});

const LOG_TYPES: Record<string, { label: string; outcome: "ok" | "fail" | "info" }> = {
  s: { label: "Signed in", outcome: "ok" },
  ssa: { label: "Silent sign-in", outcome: "ok" },
  seacft: { label: "Code exchanged", outcome: "info" },
  sertft: { label: "Token refreshed", outcome: "info" },
  slo: { label: "Signed out", outcome: "info" },
  f: { label: "Sign-in failed", outcome: "fail" },
  fp: { label: "Wrong password", outcome: "fail" },
  fu: { label: "Unknown user", outcome: "fail" },
  fsa: { label: "Silent sign-in failed", outcome: "fail" },
  fertft: { label: "Token refresh failed", outcome: "fail" },
  feacft: { label: "Code exchange failed", outcome: "fail" },
  limit_wc: { label: "Blocked IP", outcome: "fail" },
  ss: { label: "Signed up", outcome: "ok" },
};

/** Sign-in history from Auth0 logs, simplified for display. */
export function toActivity(events: LogEvent[]) {
  return events.map((e) => {
    const t = LOG_TYPES[e.type] ?? { label: e.type, outcome: "info" as const };
    const place = [e.location_info?.city_name, e.location_info?.country_name].filter(Boolean).join(", ");
    return {
      id: e.log_id ?? `${e.date}-${e.type}`,
      at: e.date,
      label: t.label,
      outcome: t.outcome,
      app: e.client_name ?? null,
      user: e.user_name ?? e.user_id ?? null,
      userId: e.user_id ?? null,
      description: e.description ?? null,
      ip: e.ip ?? null,
      place: place || null,
    };
  });
}

route.get("/:id/activity", requirePermission(P.usersRead), async (c) =>
  c.json(toActivity(await c.get("auth0").userLogs(c.req.param("id")))),
);

export default route;
