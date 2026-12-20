import { and, asc, count, eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { groupRoles, groups, userRoles } from "../../db";
import { P, PORTAL_APP, ROLE_NAME } from "../../shared/permissions";
import { audit } from "../audit";
import type { Auth0, RolePermission } from "../auth0";
import { type AppEnv, can, requirePermission } from "../context";
import {
  type Assigner,
  appKeyOf,
  assertMayAssign,
  assertMayGrantRoles,
  assertMayPassOn,
  assignerOf,
  assignProblem,
} from "../grants";
import { parseExpiry, roleAppProblem, roleAudiences } from "../policy";
import { groupMemberIds, reconcileUser, reconcileUsers, usersOfRoles } from "../reconcile";
import { bad, jsonBody, str } from "../validate";
import { listApplications } from "./applications";

/** `{ app, value }` pairs, the API shape for a permission. */
type PermRef = { app: string; value: string };

export const ADMIN_ROLE = "IAM Administrator";

async function parsePermissions(auth0: Auth0, raw: unknown): Promise<RolePermission[]> {
  if (!Array.isArray(raw)) return bad("permissions must be a list of { app, value }");
  const apps = await listApplications(auth0);
  const out: RolePermission[] = [];
  for (const p of raw as PermRef[]) {
    const app = apps.find((a) => a.key === p?.app);
    if (!app) return bad(`Unknown application ${p?.app}`);
    if (!app.permissions.some((s) => s.value === p.value)) bad(`Unknown permission ${p.app}/${p.value}`);
    out.push({ resource_server_identifier: app.audience, permission_name: p.value });
  }
  return out;
}

const key = (p: RolePermission) => `${p.resource_server_identifier} ${p.permission_name}`;

const route = new Hono<AppEnv>();

/** The caller as someone who assigns roles, or null for anyone else (grants.assignerOf, without the 403). */
const assignerOrNull = (c: Context<AppEnv>): Promise<Assigner | null> =>
  assignerOf(c).catch((e) => {
    if (e instanceof HTTPException && e.status === 403) return null;
    throw e;
  });

/** An existing role, as the one being given or taken away; 404 for an unknown id. */
async function roleToAssign(c: Context<AppEnv>, id: string) {
  const assigner = await assignerOf(c);
  const role = (await c.get("auth0").roles()).find((r) => r.id === id);
  if (!role) throw new HTTPException(404, { message: "Role not found" });
  await assertMayAssign(c, assigner, [id]);
  return role;
}

/**
 * All roles for roles:read and roles:assign. An application owner without them sees the roles of
 * their applications: the ones they can give.
 */
route.get("/", async (c) => {
  const db = c.get("db");
  const auth0 = c.get("auth0");
  const assigner = can(c.get("caller"), P.rolesRead) ? ({ all: true } as const) : await assignerOf(c);
  const mine = async (id: string) => assignProblem(assigner, await auth0.rolePermissions(id)) === null;
  const [roles, [byGroup, byUser]] = await Promise.all([
    (async () => {
      const all = await auth0.roles();
      if (assigner.all) return all;
      const out = [];
      for (const r of all) if (await mine(r.id)) out.push(r);
      return out;
    })(),
    db.batch([
      db.select({ roleId: groupRoles.roleId, n: count() }).from(groupRoles).groupBy(groupRoles.roleId),
      db.select({ roleId: userRoles.roleId, n: count() }).from(userRoles).groupBy(userRoles.roleId),
    ]),
  ]);
  const groupCount = new Map(byGroup.map((r) => [r.roleId, r.n]));
  const userCount = new Map(byUser.map((r) => [r.roleId, r.n]));
  return c.json(
    roles
      .map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description ?? "",
        groups: groupCount.get(r.id) ?? 0,
        directUsers: userCount.get(r.id) ?? 0,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
});

/** Every application's permissions, for the role editor (no applications:read needed). */
route.get("/catalog", requirePermission(P.rolesRead), async (c) =>
  c.json(
    (await listApplications(c.get("auth0"))).map((a) => ({ key: a.key, name: a.name, permissions: a.permissions })),
  ),
);

route.get("/:id", async (c) => {
  const id = c.req.param("id");
  const auth0 = c.get("auth0");
  const db = c.get("db");
  // Readable with roles:read, and by whoever may give this role (roles:assign, its application's owner).
  const assigner = await assignerOrNull(c);
  const canGrant =
    assigner !== null && assignProblem(assigner, await auth0.rolePermissions(id).catch(() => [])) === null;
  if (!can(c.get("caller"), P.rolesRead) && !canGrant)
    throw new HTTPException(403, { message: "Missing permission: roles:read" });
  const [role, perms, [withRole, direct]] = await Promise.all([
    auth0.role(id),
    auth0.rolePermissions(id),
    db.batch([
      db
        .select({ id: groups.id, name: groups.name })
        .from(groups)
        .innerJoin(groupRoles, eq(groupRoles.groupId, groups.id))
        .where(eq(groupRoles.roleId, id))
        .orderBy(asc(groups.name)),
      db
        .select({ userId: userRoles.userId, expiresAt: userRoles.expiresAt })
        .from(userRoles)
        .where(eq(userRoles.roleId, id)),
    ]),
  ]);
  const people = await auth0.usersById(direct.map((r) => r.userId));
  return c.json({
    id: role.id,
    name: role.name,
    description: role.description ?? "",
    /** The application the role belongs to (several only for roles that mixed them before that was refused). */
    apps: roleAudiences(perms).map(appKeyOf),
    canGrant,
    permissions: perms.map((p) => ({
      app: p.resource_server_identifier.replace(/^api:\/\//, ""),
      value: p.permission_name,
    })),
    groups: withRole,
    directUsers: direct.map(({ userId, expiresAt }) => ({
      userId,
      expiresAt,
      email: people.get(userId)?.email ?? null,
      name: people.get(userId)?.name ?? null,
    })),
  });
});

route.post("/", requirePermission(P.rolesWrite), async (c) => {
  const b = await jsonBody(c);
  const name = str(b, "name", { required: true, pattern: ROLE_NAME }) as string;
  const description = str(b, "description", { max: 140 }) ?? "";
  const auth0 = c.get("auth0");
  const permissions = await parsePermissions(auth0, b.permissions ?? []);
  const mixed = roleAppProblem([], roleAudiences(permissions));
  if (mixed) bad(mixed);
  assertMayPassOn(c, permissions, "This role");
  if ((await auth0.roles()).some((r) => r.name.toLowerCase() === name.toLowerCase()))
    bad(`Role ${name} already exists`);
  const role = await auth0.call<{ id: string }>("POST", "roles", { name, description });
  if (permissions.length) await auth0.call("POST", `roles/${role.id}/permissions`, { permissions });
  await audit(c, "role.create", "role", role.id, { name, permissions: permissions.map(key) });
  return c.json({ id: role.id }, 201);
});

route.patch("/:id", requirePermission(P.rolesWrite), async (c) => {
  const id = c.req.param("id");
  const b = await jsonBody(c);
  const auth0 = c.get("auth0");
  const role = await auth0.role(id);
  const name = str(b, "name", { pattern: ROLE_NAME });
  const description = str(b, "description", { max: 140 });
  if (role.name === ADMIN_ROLE && name && name !== ADMIN_ROLE) bad(`${ADMIN_ROLE} cannot be renamed`);
  // Names are unique: the administrator role in particular is found by its name.
  if (
    name &&
    name !== role.name &&
    (await auth0.roles()).some((r) => r.id !== id && r.name.toLowerCase() === name.toLowerCase())
  )
    bad(`Role ${name} already exists`);
  if (name !== undefined || description !== undefined) {
    await auth0.call("PATCH", `roles/${id}`, {
      name: name ?? role.name,
      description: description ?? role.description ?? "",
    });
  }

  let changed = { added: [] as string[], removed: [] as string[] };
  if (b.permissions !== undefined) {
    const want = await parsePermissions(auth0, b.permissions);
    const have = await auth0.rolePermissions(id);
    const wantKeys = new Set(want.map(key));
    const haveKeys = new Set(have.map(key));
    const add = want.filter((p) => !haveKeys.has(key(p)));
    const remove = have
      .filter((p) => !wantKeys.has(key(p)))
      .map(({ resource_server_identifier, permission_name }) => ({ resource_server_identifier, permission_name }));
    if (role.name === ADMIN_ROLE && remove.some((p) => p.resource_server_identifier === `api://${PORTAL_APP}`)) {
      bad(`${ADMIN_ROLE} must keep every portal permission`);
    }
    const mixed = roleAppProblem(roleAudiences(have.filter((p) => wantKeys.has(key(p)))), roleAudiences(add));
    if (mixed) bad(mixed);
    assertMayPassOn(c, add, "Adding these permissions");
    if (add.length) await auth0.call("POST", `roles/${id}/permissions`, { permissions: add });
    if (remove.length) await auth0.call("DELETE", `roles/${id}/permissions`, { permissions: remove });
    changed = { added: add.map(key), removed: remove.map(key) };
  }

  // A change to `access` permissions changes which apps holders may open.
  const touchesAccess = [...changed.added, ...changed.removed].some((k) => k.endsWith(" access"));
  const db = c.get("db");
  const failed = touchesAccess ? await reconcileUsers(db, auth0, await usersOfRoles(db, [id])) : [];
  await audit(c, "role.update", "role", id, { name, description, ...changed });
  return c.json({ ok: true, failed });
});

route.delete("/:id", requirePermission(P.rolesWrite), async (c) => {
  const id = c.req.param("id");
  const auth0 = c.get("auth0");
  const db = c.get("db");
  const role = await auth0.role(id).catch(() => {
    throw new HTTPException(404, { message: "Role not found" });
  });
  if (role.name === ADMIN_ROLE) bad(`${ADMIN_ROLE} cannot be deleted`);
  const affected = await usersOfRoles(db, [id]);
  await db.batch([
    db.delete(groupRoles).where(eq(groupRoles.roleId, id)),
    db.delete(userRoles).where(eq(userRoles.roleId, id)),
  ]);
  await auth0.call("DELETE", `roles/${id}`);
  const failed = await reconcileUsers(db, auth0, affected);
  await audit(c, "role.delete", "role", id, { name: role.name, reconciled: affected.length });
  return failed.length ? c.json({ failed }, 207) : c.body(null, 204);
});

// --- giving a role to one group or one user ---
// For roles:assign and for the owner of the role's application. Unlike PUT /groups/:id/roles and
// PUT /users/:id/roles these need no view of the group's or user's other roles.

route.put("/:id/groups/:groupId", async (c) => {
  const id = c.req.param("id");
  const groupId = c.req.param("groupId");
  await roleToAssign(c, id);
  const db = c.get("db");
  if (!(await db.query.groups.findFirst({ columns: { id: true }, where: eq(groups.id, groupId) })))
    throw new HTTPException(404, { message: "Group not found" });
  await assertMayGrantRoles(c, [id]);
  const added = await db
    .insert(groupRoles)
    .values({ groupId, roleId: id })
    .onConflictDoNothing()
    .returning({ roleId: groupRoles.roleId });
  if (!added.length) return c.json({ ok: true, failed: [] });
  const failed = await reconcileUsers(db, c.get("auth0"), await groupMemberIds(db, groupId));
  await audit(c, "group.roles.set", "group", groupId, { added: [id], removed: [] });
  return c.json({ ok: true, failed });
});

route.delete("/:id/groups/:groupId", async (c) => {
  const id = c.req.param("id");
  const groupId = c.req.param("groupId");
  await assertMayAssign(c, await assignerOf(c), [id]);
  const db = c.get("db");
  const removed = await db
    .delete(groupRoles)
    .where(and(eq(groupRoles.groupId, groupId), eq(groupRoles.roleId, id)))
    .returning({ roleId: groupRoles.roleId });
  if (!removed.length) throw new HTTPException(404, { message: "That group does not have this role" });
  const failed = await reconcileUsers(db, c.get("auth0"), await groupMemberIds(db, groupId));
  await audit(c, "group.roles.set", "group", groupId, { added: [], removed: [id] });
  return failed.length ? c.json({ failed }, 207) : c.body(null, 204);
});

/**
 * Gives the role directly to the person with this email, optionally until an end date (giving it
 * again changes the end date). Body: { email: string, expiresAt?: "2027-01-31" | ISO date-time | null }.
 */
route.post("/:id/users", async (c) => {
  const id = c.req.param("id");
  await roleToAssign(c, id);
  const b = await jsonBody(c);
  const email = (str(b, "email", { required: true, max: 254 }) as string).toLowerCase();
  let expiresAt: string | null;
  try {
    expiresAt = parseExpiry(b.expiresAt);
  } catch (e) {
    return bad(`End date ${(e as Error).message}`);
  }
  await assertMayGrantRoles(c, [id]);
  const auth0 = c.get("auth0");
  const db = c.get("db");
  // Only accounts that proved they own the email, as for group members.
  const found = (await auth0.usersByEmail(email)).filter((u) => u.email_verified);
  if (!found.length) bad(`No account with the verified email ${email}. They need to sign in once first.`);
  for (const u of found) {
    await db
      .insert(userRoles)
      .values({ userId: u.user_id, roleId: id, expiresAt })
      .onConflictDoUpdate({ target: [userRoles.userId, userRoles.roleId], set: { expiresAt } });
    await reconcileUser(db, auth0, u.user_id);
    await audit(c, "user.roles.set", "user", u.user_id, {
      added: [id],
      removed: [],
      expires: expiresAt ? { [id]: expiresAt } : {},
    });
  }
  return c.json({ added: found.map((u) => u.user_id) }, 201);
});

route.delete("/:id/users/:userId", async (c) => {
  const id = c.req.param("id");
  const userId = c.req.param("userId");
  await assertMayAssign(c, await assignerOf(c), [id]);
  const db = c.get("db");
  const removed = await db
    .delete(userRoles)
    .where(and(eq(userRoles.userId, userId), eq(userRoles.roleId, id)))
    .returning({ roleId: userRoles.roleId });
  if (!removed.length) throw new HTTPException(404, { message: "That user does not hold this role directly" });
  await reconcileUser(db, c.get("auth0"), userId);
  await audit(c, "user.roles.set", "user", userId, { added: [], removed: [id], expires: {} });
  return c.body(null, 204);
});

export default route;
