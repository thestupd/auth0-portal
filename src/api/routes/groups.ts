import { and, asc, count, eq, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { accessRequests, type Db, groupMembers, groupRoles, groups, invites } from "../../db";
import { P, SLUG } from "../../shared/permissions";
import { audit } from "../audit";
import { type AppEnv, can, requirePermission } from "../context";
import { assertMayGrantGroup, assertMayGrantRoles } from "../grants";
import { isActive, ownerChangeProblem, parseExpiry, RESERVED_GROUP_NAMES } from "../policy";
import { assertSelfService } from "../portal-settings";
import { activeMember, groupMemberIds, reconcileUser, reconcileUsers } from "../reconcile";
import { bad, bool, jsonBody, str, strList } from "../validate";

const route = new Hono<AppEnv>();

export const groupNames = (db: Db) =>
  db.select({ id: groups.id, name: groups.name }).from(groups).orderBy(asc(groups.name));

async function getGroup(db: Db, id: string) {
  const g = await db.query.groups.findFirst({ where: eq(groups.id, id) });
  if (!g) throw new HTTPException(404, { message: "Group not found" });
  return g;
}

function membership(db: Db, groupId: string, userId: string) {
  return db.query.groupMembers.findFirst({
    columns: { isOwner: true, expiresAt: true },
    where: and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)),
  });
}

/** An owner whose membership has not ended (a lapsed one keeps no owner rights until it is removed). */
async function isOwner(db: Db, groupId: string, userId: string) {
  const m = await membership(db, groupId, userId);
  return Boolean(m?.isOwner && isActive(m.expiresAt));
}

/** Who is changing members: an administrator (groups:write), or an owner and when their own membership ends. */
type Manager = { admin: true } | { admin: false; ownerExpiresAt: string | null };

/** Admins (groups:write) manage every group; owners manage their own group's members. */
async function assertCanManageMembers(c: Context<AppEnv>, groupId: string): Promise<Manager> {
  const caller = c.get("caller");
  if (can(caller, P.groupsWrite)) return { admin: true };
  const m = await membership(c.get("db"), groupId, caller.sub);
  if (m?.isOwner && isActive(m.expiresAt)) return { admin: false, ownerExpiresAt: m.expiresAt };
  throw new HTTPException(403, { message: "Only group owners or administrators can change members" });
}

/**
 * Owners cannot change their own membership or give access that outlasts their own
 * (policy.ownerChangeProblem). `expiry` is the end date being set, undefined when it is not changing.
 */
function assertOwnerMay(manager: Manager, self: boolean, expiry: string | null | undefined) {
  if (manager.admin) return;
  const problem = ownerChangeProblem({ ownerExpiresAt: manager.ownerExpiresAt, self, expiry });
  if (problem) throw new HTTPException(403, { message: problem });
}

function expiryFrom(body: Record<string, unknown>) {
  try {
    return parseExpiry(body.expiresAt);
  } catch (e) {
    return bad(`End date ${(e as Error).message}`);
  }
}

/** Unique-constraint violations surface as a friendly 400. */
async function uniqueName<T>(name: string, run: () => Promise<T>) {
  try {
    return await run();
  } catch (e) {
    if (String((e as Error)?.cause ?? e).includes("UNIQUE")) bad(`Group ${name} already exists`);
    throw e;
  }
}

route.get("/", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const members = db
    .select({ groupId: groupMembers.groupId, n: count().as("members") })
    .from(groupMembers)
    .groupBy(groupMembers.groupId)
    .as("m");
  const roleCounts = db
    .select({ groupId: groupRoles.groupId, n: count().as("roles") })
    .from(groupRoles)
    .groupBy(groupRoles.groupId)
    .as("r");
  const mine = db
    .select({ groupId: groupMembers.groupId, isOwner: groupMembers.isOwner })
    .from(groupMembers)
    .where(and(eq(groupMembers.userId, caller.sub), activeMember))
    .as("me");

  const rows = await db
    .select({
      id: groups.id,
      name: groups.name,
      description: groups.description,
      members: sql<number>`coalesce(${members.n}, 0)`,
      roles: sql<number>`coalesce(${roleCounts.n}, 0)`,
      owned: sql<number>`coalesce(${mine.isOwner}, 0)`,
    })
    .from(groups)
    .leftJoin(members, eq(members.groupId, groups.id))
    .leftJoin(roleCounts, eq(roleCounts.groupId, groups.id))
    .leftJoin(mine, eq(mine.groupId, groups.id))
    .orderBy(asc(groups.name));

  const visible = can(caller, P.groupsRead) ? rows : rows.filter((g) => g.owned === 1);
  return c.json(visible.map((g) => ({ ...g, owned: g.owned === 1 })));
});

/** Every group's id and name, for choosing the group to give a role to (groups:read or roles:assign). */
route.get("/names", async (c) => {
  const caller = c.get("caller");
  if (!can(caller, P.groupsRead) && !can(caller, P.rolesAssign))
    throw new HTTPException(403, { message: "Missing permission: groups:read" });
  return c.json(await groupNames(c.get("db")));
});

route.get("/:id", async (c) => {
  const id = c.req.param("id");
  const caller = c.get("caller");
  const db = c.get("db");
  const g = await getGroup(db, id);
  const owner = await isOwner(db, id, caller.sub);
  if (!can(caller, P.groupsRead) && !owner) throw new HTTPException(403, { message: "Not allowed to view this group" });

  const [members, roleRows, pending] = await db.batch([
    db.select().from(groupMembers).where(eq(groupMembers.groupId, id)),
    db.select({ roleId: groupRoles.roleId }).from(groupRoles).where(eq(groupRoles.groupId, id)),
    db.select().from(invites).where(eq(invites.groupId, id)).orderBy(asc(invites.email)),
  ]);
  const auth0 = c.get("auth0");
  const [people, roles] = await Promise.all([auth0.usersById(members.map((m) => m.userId)), auth0.roles()]);
  return c.json({
    id: g.id,
    name: g.name,
    description: g.description,
    createdAt: g.createdAt,
    canManageMembers: can(caller, P.groupsWrite) || owner,
    selfService: g.selfService,
    canEdit: can(caller, P.groupsWrite) || (g.selfService && owner),
    canAssignRoles: can(caller, P.rolesAssign),
    members: members
      .map((m) => {
        const u = people.get(m.userId);
        return {
          userId: m.userId,
          email: u?.email ?? null,
          name: u?.name ?? null,
          picture: u?.picture ?? null,
          isOwner: m.isOwner,
          addedAt: m.addedAt,
          expiresAt: m.expiresAt,
        };
      })
      .sort((a, b) => (a.email ?? a.userId).localeCompare(b.email ?? b.userId)),
    invites: pending.map((i) => ({
      email: i.email,
      isOwner: i.isOwner,
      expiresAt: i.expiresAt,
      createdAt: i.createdAt,
    })),
    roles: roleRows.map(({ roleId }) => ({
      id: roleId,
      name: roles.find((r) => r.id === roleId)?.name ?? "(deleted role)",
    })),
  });
});

/**
 * Creates a group. With groups:write, an ordinary group. Without it, when the portal's settings
 * allow, a member's own (self-service) group: they become its owner, within the limit per member.
 */
route.post("/", async (c) => {
  const caller = c.get("caller");
  const db = c.get("db");
  const selfService = !can(caller, P.groupsWrite);
  if (selfService) {
    const [mine] = await db
      .select({ n: count() })
      .from(groupMembers)
      .innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .where(and(eq(groupMembers.userId, caller.sub), eq(groupMembers.isOwner, true), eq(groups.selfService, true)));
    await assertSelfService(c, "groups", mine?.n ?? 0);
  }
  const b = await jsonBody(c);
  const name = str(b, "name", { required: true, pattern: SLUG }) as string;
  if (selfService && RESERVED_GROUP_NAMES.includes(name)) bad(`The name ${name} is reserved. Choose another.`);
  const description = str(b, "description", { max: 255 }) ?? "";
  const id = crypto.randomUUID();
  await uniqueName(name, () => db.insert(groups).values({ id, name, description, selfService }));
  if (selfService) {
    await db.insert(groupMembers).values({ groupId: id, userId: caller.sub, isOwner: true });
    // The new group's name joins the creator's `groups` claim.
    await reconcileUser(db, c.get("auth0"), caller.sub);
  }
  await audit(c, "group.create", "group", id, { name, selfService });
  return c.json({ id }, 201);
});

/**
 * The group's own record (name, description, deleting it) is for groups:write, and for the owners
 * of a self-service group. Owners of any other group manage its members only.
 */
async function assertCanManageGroup(c: Context<AppEnv>, id: string) {
  const g = await getGroup(c.get("db"), id);
  if (can(c.get("caller"), P.groupsWrite)) return g;
  if (g.selfService && (await isOwner(c.get("db"), id, c.get("caller").sub))) return g;
  throw new HTTPException(403, {
    message: g.selfService
      ? "Only this group's owners or administrators can change or delete it"
      : "Missing permission: groups:write",
  });
}

route.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const g = await assertCanManageGroup(c, id);
  const b = await jsonBody(c);
  const db = c.get("db");
  const name = str(b, "name", { pattern: SLUG }) ?? g.name;
  if (name !== g.name && !can(c.get("caller"), P.groupsWrite) && RESERVED_GROUP_NAMES.includes(name))
    bad(`The name ${name} is reserved. Choose another.`);
  const description = str(b, "description", { max: 255 }) ?? g.description;
  await uniqueName(name, () =>
    db.update(groups).set({ name, description, updatedAt: sql`(current_timestamp)` }).where(eq(groups.id, id)),
  );
  // The group name is part of members' `groups` claim.
  const failed = name !== g.name ? await reconcileUsers(db, c.get("auth0"), await groupMemberIds(db, id)) : [];
  await audit(c, "group.update", "group", id, {
    from: { name: g.name, description: g.description },
    to: { name, description },
  });
  return c.json({ ok: true, failed });
});

route.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.get("db");
  const g = await assertCanManageGroup(c, id);
  const members = await groupMemberIds(db, id);
  await db.delete(groups).where(eq(groups.id, id)); // cascades members and roles
  await db
    .delete(accessRequests)
    .where(
      and(eq(accessRequests.kind, "group"), eq(accessRequests.subjectId, id), eq(accessRequests.status, "pending")),
    );
  const failed = await reconcileUsers(db, c.get("auth0"), members);
  await audit(c, "group.delete", "group", id, { name: g.name, members: members.length });
  return failed.length ? c.json({ failed }, 207) : c.body(null, 204);
});

/** Replaces the group's roles. Granting roles is a privileged action, so owners cannot do it. */
route.put("/:id/roles", requirePermission(P.rolesAssign), async (c) => {
  const id = c.req.param("id");
  const roleIds = strList(await jsonBody(c), "roleIds") ?? bad("roleIds is required");
  const db = c.get("db");
  const auth0 = c.get("auth0");
  await getGroup(db, id);
  const known = new Set((await auth0.roles()).map((r) => r.id));
  for (const r of roleIds) if (!known.has(r)) bad(`Unknown role ${r}`);

  const before = (
    await db.select({ roleId: groupRoles.roleId }).from(groupRoles).where(eq(groupRoles.groupId, id))
  ).map((r) => r.roleId);
  await assertMayGrantRoles(
    c,
    roleIds.filter((r) => !before.includes(r)),
  );
  await db.batch([
    db.delete(groupRoles).where(eq(groupRoles.groupId, id)),
    ...roleIds.map((roleId) => db.insert(groupRoles).values({ groupId: id, roleId })),
  ]);
  const failed = await reconcileUsers(db, auth0, await groupMemberIds(db, id));
  await audit(c, "group.roles.set", "group", id, {
    added: roleIds.filter((r) => !before.includes(r)),
    removed: before.filter((r) => !roleIds.includes(r)),
  });
  return c.json({ ok: true, failed });
});

/**
 * Adds a member by email, optionally with an end date. Someone who has not signed
 * in yet gets an invite instead, applied when they first open the portal.
 */
route.post("/:id/members", async (c) => {
  const id = c.req.param("id");
  const db = c.get("db");
  await getGroup(db, id);
  const manager = await assertCanManageMembers(c, id);
  const b = await jsonBody(c);
  const email = (str(b, "email", { required: true, max: 254 }) as string).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad("Enter a valid email address");
  const isOwnerFlag = bool(b, "isOwner") ?? false;
  const expiresAt = expiryFrom(b);
  assertOwnerMay(manager, false, expiresAt);
  await assertMayGrantGroup(c, id);
  const auth0 = c.get("auth0");
  // Only accounts that proved they own the email. An unverified account (e.g. a password sign-up
  // with someone else's address) gets nothing; the invite waits until the email is verified.
  const found = (await auth0.usersByEmail(email)).filter((u) => u.email_verified);
  if (!found.length) {
    await db
      .insert(invites)
      .values({ groupId: id, email, isOwner: isOwnerFlag, expiresAt, invitedBy: c.get("caller").email })
      .onConflictDoUpdate({ target: [invites.groupId, invites.email], set: { isOwner: isOwnerFlag, expiresAt } });
    await audit(c, "group.invite.create", "group", id, { email, isOwner: isOwnerFlag, expiresAt });
    return c.json({ added: [], invited: email }, 201);
  }
  // Adding an address of your own would re-add you with a new end date: the same as changing your membership.
  if (found.some((u) => u.user_id === c.get("caller").sub)) assertOwnerMay(manager, true, expiresAt);
  for (const u of found) {
    await db
      .insert(groupMembers)
      .values({ groupId: id, userId: u.user_id, isOwner: isOwnerFlag, expiresAt })
      .onConflictDoUpdate({
        target: [groupMembers.groupId, groupMembers.userId],
        set: { isOwner: isOwnerFlag, expiresAt },
      });
    await reconcileUser(db, auth0, u.user_id);
    await audit(c, "group.member.add", "group", id, { userId: u.user_id, email, isOwner: isOwnerFlag, expiresAt });
  }
  return c.json({ added: found.map((u) => u.user_id), invited: null }, 201);
});

/** Changes a member's owner flag and/or end date (`expiresAt: null` removes the end date). */
route.patch("/:id/members/:userId", async (c) => {
  const id = c.req.param("id");
  const userId = c.req.param("userId");
  const manager = await assertCanManageMembers(c, id);
  const b = await jsonBody(c);
  const set: { isOwner?: boolean; expiresAt?: string | null } = {};
  const isOwnerFlag = bool(b, "isOwner");
  if (isOwnerFlag !== undefined) set.isOwner = isOwnerFlag;
  if ("expiresAt" in b) set.expiresAt = expiryFrom(b);
  if (!Object.keys(set).length) bad("Nothing to change");
  const current = await membership(c.get("db"), id, userId);
  if (!current) throw new HTTPException(404, { message: "Member not found" });
  assertOwnerMay(manager, userId === c.get("caller").sub, set.expiresAt);
  // Making access last longer (or restoring a lapsed one) gives the group's roles again.
  const longer =
    set.expiresAt !== undefined &&
    current.expiresAt !== null &&
    (set.expiresAt === null || set.expiresAt > current.expiresAt);
  if (longer) await assertMayGrantGroup(c, id);
  const updated = await c
    .get("db")
    .update(groupMembers)
    .set(set)
    .where(and(eq(groupMembers.groupId, id), eq(groupMembers.userId, userId)))
    .returning({ userId: groupMembers.userId });
  if (!updated.length) throw new HTTPException(404, { message: "Member not found" });
  if (set.isOwner !== undefined)
    await audit(c, set.isOwner ? "group.owner.add" : "group.owner.remove", "group", id, { userId });
  if ("expiresAt" in set) {
    // Extending a lapsed (not yet removed) membership grants access again.
    await reconcileUser(c.get("db"), c.get("auth0"), userId);
    await audit(c, "group.member.expiry", "group", id, { userId, expiresAt: set.expiresAt });
  }
  return c.json({ ok: true });
});

route.delete("/:id/invites/:email", async (c) => {
  const id = c.req.param("id");
  const email = c.req.param("email").toLowerCase();
  await assertCanManageMembers(c, id);
  const removed = await c
    .get("db")
    .delete(invites)
    .where(and(eq(invites.groupId, id), eq(invites.email, email)))
    .returning({ email: invites.email });
  if (!removed.length) throw new HTTPException(404, { message: "Invite not found" });
  await audit(c, "group.invite.revoke", "group", id, { email });
  return c.body(null, 204);
});

route.delete("/:id/members/:userId", async (c) => {
  const id = c.req.param("id");
  const userId = c.req.param("userId");
  await assertCanManageMembers(c, id);
  const db = c.get("db");
  const removed = await db
    .delete(groupMembers)
    .where(and(eq(groupMembers.groupId, id), eq(groupMembers.userId, userId)))
    .returning({ userId: groupMembers.userId });
  if (!removed.length) throw new HTTPException(404, { message: "Member not found" });
  await reconcileUser(db, c.get("auth0"), userId);
  await audit(c, "group.member.remove", "group", id, { userId });
  return c.body(null, 204);
});

export default route;
