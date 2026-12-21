/**
 * Account linking: one person, several sign-in methods (Google, password, ...) on one Auth0 user.
 *
 * Auth0 does the linking itself; the portal's part is the data it keys by user id. When account B is
 * linked into A, B's user id stops existing, so B's group memberships, direct roles and application
 * ownerships move to A (the longer end date wins, owner if either was) and A is reconciled.
 *
 * Links happen two ways: the login action links a new sign-in method on first use when both
 * accounts have a verified email (auth0/actions/rbac-claims.js), and administrators link from the
 * user page. The nightly sync moves rows of ids the login action linked away (`adoptLinkedId`).
 */
import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { applicationOwners, groupMembers, userRoles } from "../db";
import type { Auth0, User } from "./auth0";
import { laterExpiry, linkProblem, splitUserId } from "./policy";
import { reconcileUser } from "./reconcile";

/** Moves every membership, direct role and application ownership of `fromId` to `toId`. Returns what moved. */
export async function mergeUserData(db: Db, fromId: string, toId: string) {
  const [fromMembers, toMembers, fromRoles, toRoles] = await db.batch([
    db.select().from(groupMembers).where(eq(groupMembers.userId, fromId)),
    db.select().from(groupMembers).where(eq(groupMembers.userId, toId)),
    db.select().from(userRoles).where(eq(userRoles.userId, fromId)),
    db.select().from(userRoles).where(eq(userRoles.userId, toId)),
  ]);
  // Application ownerships have nothing to merge: they move as they are.
  const owned = await db.select().from(applicationOwners).where(eq(applicationOwners.userId, fromId));
  if (owned.length)
    await db.batch([
      db.delete(applicationOwners).where(eq(applicationOwners.userId, fromId)),
      ...owned.map((o) =>
        db
          .insert(applicationOwners)
          .values({ appKey: o.appKey, userId: toId, addedAt: o.addedAt })
          .onConflictDoNothing(),
      ),
    ]);
  if (!fromMembers.length && !fromRoles.length) return { groups: 0, roles: 0 };
  const memberOf = new Map(toMembers.map((m) => [m.groupId, m]));
  const roleOf = new Map(toRoles.map((r) => [r.roleId, r]));
  const writes = [
    ...fromMembers.map((m) => {
      const had = memberOf.get(m.groupId);
      return db
        .insert(groupMembers)
        .values({
          groupId: m.groupId,
          userId: toId,
          isOwner: m.isOwner || Boolean(had?.isOwner),
          expiresAt: had ? laterExpiry(had.expiresAt, m.expiresAt) : m.expiresAt,
        })
        .onConflictDoUpdate({
          target: [groupMembers.groupId, groupMembers.userId],
          set: {
            isOwner: m.isOwner || Boolean(had?.isOwner),
            expiresAt: had ? laterExpiry(had.expiresAt, m.expiresAt) : m.expiresAt,
          },
        });
    }),
    ...fromRoles.map((r) => {
      const had = roleOf.get(r.roleId);
      const expiresAt = had ? laterExpiry(had.expiresAt, r.expiresAt) : r.expiresAt;
      return db
        .insert(userRoles)
        .values({ userId: toId, roleId: r.roleId, expiresAt })
        .onConflictDoUpdate({ target: [userRoles.userId, userRoles.roleId], set: { expiresAt } });
    }),
  ];
  await db.batch([
    db.delete(groupMembers).where(eq(groupMembers.userId, fromId)),
    db.delete(userRoles).where(eq(userRoles.userId, fromId)),
    ...writes,
  ]);
  return { groups: fromMembers.length, roles: fromRoles.length };
}

/** Links `secondaryId` into `primaryId` in Auth0, then merges the portal's data and syncs. */
export async function linkAccounts(db: Db, auth0: Auth0, primaryId: string, secondaryId: string) {
  const [primary, secondary]: [User, User] = await Promise.all([auth0.user(primaryId), auth0.user(secondaryId)]);
  const problem = linkProblem(primary, secondary);
  if (problem) throw new LinkError(problem);
  const identity = secondary.identities?.[0];
  const target = identity
    ? { provider: identity.provider, providerUserId: identity.user_id }
    : splitUserId(secondary.user_id);
  await auth0.linkUser(primaryId, target);
  const moved = await mergeUserData(db, secondaryId, primaryId);
  await reconcileUser(db, auth0, primaryId);
  return { secondary, connection: identity?.connection ?? target.provider, moved };
}

/**
 * For a user id the portal holds data for but Auth0 no longer knows: if it was linked into another
 * account (by the login action), moves its data there and returns the new id.
 */
export async function adoptLinkedId(db: Db, auth0: Auth0, userId: string) {
  const { provider, providerUserId } = splitUserId(userId);
  const owner = await auth0.userByIdentity(provider, providerUserId);
  if (!owner || owner.user_id === userId) return null;
  const moved = await mergeUserData(db, userId, owner.user_id);
  return { primaryId: owner.user_id, moved };
}

export class LinkError extends Error {}
