import { and, asc, count, eq, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { type Db, groupMembers, groupRoles, groups, invites } from "../../db";
import { P, SLUG } from "../../shared/permissions";
import { audit } from "../audit";
import { type AppEnv, can, requirePermission } from "../context";
import { parseExpiry } from "../policy";
import { groupMemberIds, reconcileUser, reconcileUsers } from "../reconcile";
import { bad, bool, jsonBody, str, strList } from "../validate";

const route = new Hono<AppEnv>();

async function getGroup(db: Db, id: string) {
  const g = await db.query.groups.findFirst({ where: eq(groups.id, id) });
  if (!g) throw new HTTPException(404, { message: "Group not found" });
  return g;
}

async function isOwner(db: Db, groupId: string, userId: string) {
  const row = await db.query.groupMembers.findFirst({
    columns: { isOwner: true },
    where: and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)),
  });
  return Boolean(row?.isOwner);
}

/** Admins (groups:write) manage every group; owners manage their own group's members. */
async function assertCanManageMembers(c: Context<AppEnv>, groupId: string) {
  const caller = c.get("caller");
  if (can(caller, P.groupsWrite) || (await isOwner(c.get("db"), groupId, caller.sub))) return;
  throw new HTTPException(403, { message: "Only group owners or administrators can change members" });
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
    .where(eq(groupMembers.userId, caller.sub))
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
    canEdit: can(caller, P.groupsWrite),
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

route.post("/", requirePermission(P.groupsWrite), async (c) => {
  const b = await jsonBody(c);
  const name = str(b, "name", { required: true, pattern: SLUG }) as string;
  const description = str(b, "description", { max: 255 }) ?? "";
  const id = crypto.randomUUID();
  await uniqueName(name, () => c.get("db").insert(groups).values({ id, name, description }));
  await audit(c, "group.create", "group", id, { name });
  return c.json({ id }, 201);
});

route.patch("/:id", requirePermission(P.groupsWrite), async (c) => {
  const id = c.req.param("id");
  const b = await jsonBody(c);
  const db = c.get("db");
  const g = await getGroup(db, id);
  const name = str(b, "name", { pattern: SLUG }) ?? g.name;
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

route.delete("/:id", requirePermission(P.groupsWrite), async (c) => {
  const id = c.req.param("id");
  const db = c.get("db");
  const g = await getGroup(db, id);
  const members = await groupMemberIds(db, id);
  await db.delete(groups).where(eq(groups.id, id)); // cascades members and roles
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
  await assertCanManageMembers(c, id);
  const b = await jsonBody(c);
  const email = (str(b, "email", { required: true, max: 254 }) as string).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad("Enter a valid email address");
  const isOwnerFlag = bool(b, "isOwner") ?? false;
  const expiresAt = expiryFrom(b);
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
  await assertCanManageMembers(c, id);
  const b = await jsonBody(c);
  const set: { isOwner?: boolean; expiresAt?: string | null } = {};
  const isOwnerFlag = bool(b, "isOwner");
  if (isOwnerFlag !== undefined) set.isOwner = isOwnerFlag;
  if ("expiresAt" in b) set.expiresAt = expiryFrom(b);
  if (!Object.keys(set).length) bad("Nothing to change");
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
