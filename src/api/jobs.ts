/**
 * Background work, run by the Worker's cron triggers (src/server.ts) and on demand
 * from the API:
 *
 *   hourly  expireAccess + applyPendingInvites
 *   daily   syncAll: re-applies the portal's view to every relevant Auth0 user and
 *           records any drift (roles changed in the Auth0 dashboard, failed syncs)
 */
import { and, count, eq, isNotNull, lte, sql } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { applicationOwners, type Db, getDb, groupMembers, invites, userRoles } from "../db";
import { pushActivationRules } from "./activation";
import { applyApiAccessPolicy } from "./api-access";
import { type Actor, SYSTEM, writeAudit } from "./audit";
import { Auth0 } from "./auth0";
import { adoptLinkedId } from "./linking";
import { syncGuard } from "./policy";
import {
  type AccessCache,
  applyPlan,
  currentRolesByUser,
  type Plan,
  planChanges,
  planUser,
  planUsers,
  reconcileUsers,
} from "./reconcile";
import { applyTokenLifetime, collectUsage } from "./usage";

export const HOURLY_CRON = "17 * * * *";
export const DAILY_CRON = "40 2 * * *";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Deletes memberships and direct grants whose end date has passed, then reconciles those users. */
export async function expireAccess(db: Db, auth0: Auth0) {
  const nowSql = sql`current_timestamp`;
  const [members, grants] = await db.batch([
    db
      .delete(groupMembers)
      .where(and(isNotNull(groupMembers.expiresAt), lte(groupMembers.expiresAt, nowSql)))
      .returning(),
    db
      .delete(userRoles)
      .where(and(isNotNull(userRoles.expiresAt), lte(userRoles.expiresAt, nowSql)))
      .returning(),
  ]);
  for (const m of members)
    await writeAudit(db, SYSTEM, "group.member.expire", "group", m.groupId, {
      userId: m.userId,
      expiresAt: m.expiresAt,
    });
  for (const g of grants)
    await writeAudit(db, SYSTEM, "user.role.expire", "user", g.userId, { roleId: g.roleId, expiresAt: g.expiresAt });
  const failed = await reconcileUsers(
    db,
    auth0,
    [...members, ...grants].map((r) => r.userId),
  );
  return { memberships: members.length, roles: grants.length, failed };
}

/** Turns this person's invites into memberships. The caller must have checked the email is theirs and verified. */
export async function applyInvitesFor(db: Db, auth0: Auth0, userId: string, email: string, actor: Actor = SYSTEM) {
  const pending = await db.select().from(invites).where(eq(invites.email, email.toLowerCase()));
  if (!pending.length) return [];
  await db.batch([
    db.delete(invites).where(eq(invites.email, email.toLowerCase())),
    ...pending.map((i) =>
      db
        .insert(groupMembers)
        .values({ groupId: i.groupId, userId, isOwner: i.isOwner, expiresAt: i.expiresAt })
        .onConflictDoNothing(),
    ),
  ]);
  const failed = await reconcileUsers(db, auth0, [userId]);
  for (const i of pending)
    await writeAudit(db, actor, "group.invite.accept", "group", i.groupId, {
      userId,
      email: i.email,
      isOwner: i.isOwner,
      invitedBy: i.invitedBy,
    });
  return pending.map((i) => ({ groupId: i.groupId, failed }));
}

/** Applies invites for people Auth0 now knows with a verified email (e.g. they signed in to another app). */
export async function applyPendingInvites(db: Db, auth0: Auth0) {
  const emails = await db.selectDistinct({ email: invites.email }).from(invites);
  let applied = 0;
  const failed: { email: string; error: string }[] = [];
  for (const { email } of emails) {
    try {
      const users = (await auth0.usersByEmail(email)).filter((u) => u.email_verified);
      // Only an unambiguous match: one verified account for the email.
      if (users.length === 1) applied += (await applyInvitesFor(db, auth0, users[0].user_id, email)).length;
    } catch (e) {
      failed.push({ email, error: errorText(e) });
    }
  }
  return { applied, failed };
}

export type SyncResult = {
  at: string;
  applied: boolean;
  blockedReason?: string;
  checked: number;
  drift: Pick<Plan, "userId" | "email" | "add" | "remove" | "losesApps">[];
  failed: { userId: string; error: string }[];
};

/**
 * Plans every user the portal or Auth0 associates with access, then applies the
 * changes unless the safety guard (policy.syncGuard) refuses.
 */
export async function syncAll(db: Db, auth0: Auth0, opts: { force?: boolean; actor?: Actor } = {}) {
  const [[members], [grants], d1Users] = await Promise.all([
    db.select({ n: count() }).from(groupMembers),
    db.select({ n: count() }).from(userRoles),
    db
      .select({ userId: groupMembers.userId })
      .from(groupMembers)
      .union(db.select({ userId: userRoles.userId }).from(userRoles))
      // Owners too, so an owner's id that was linked into another account is adopted below.
      .union(db.select({ userId: applicationOwners.userId }).from(applicationOwners)),
  ]);
  const ids = new Set(d1Users.map((u) => u.userId));
  // Bulk reads: current roles once per role, metadata 50 users per search call.
  const rolesByUser = await currentRolesByUser(auth0);
  for (const id of rolesByUser.keys()) ids.add(id);
  for (const u of await auth0.searchAllUsers("_exists_:app_metadata.apps")) ids.add(u.user_id);

  const cache: AccessCache = new Map();
  const plans: Plan[] = [];
  const failed: SyncResult["failed"] = [];
  const linked: { from: string; to: string; groups: number; roles: number }[] = [];
  const planned = new Set<string>();
  const planOne = async (id: string): Promise<void> => {
    if (planned.has(id)) return;
    planned.add(id);
    try {
      const p = await planUser(db, auth0, id, cache);
      if (planChanges(p)) plans.push(p);
    } catch (e) {
      // A user id Auth0 no longer knows may have been linked into another account at sign-in:
      // move its data to that account and plan that one instead.
      if (e instanceof HTTPException && e.status === 404) {
        const adopted = await adoptLinkedId(db, auth0, id).catch(() => null);
        if (adopted) {
          linked.push({ from: id, to: adopted.primaryId, ...adopted.moved });
          // (Re)plan the account the data moved to, even if it was planned before the move.
          ids.add(adopted.primaryId);
          planned.delete(adopted.primaryId);
          const stale = plans.findIndex((p) => p.userId === adopted.primaryId);
          if (stale >= 0) plans.splice(stale, 1);
          await planOne(adopted.primaryId);
          return;
        }
      }
      failed.push({ userId: id, error: errorText(e) });
    }
  };
  const bulk = await planUsers(db, auth0, [...ids], { rolesByUser, metadata: "search", cache });
  for (const [id, p] of bulk.plans) {
    planned.add(id);
    if (planChanges(p)) plans.push(p);
  }
  // Whatever the bulk pass could not plan (not in the search index yet, linked away, errors): one by one.
  for (const id of [...ids]) await planOne(id);
  if (linked.length) await writeAudit(db, opts.actor ?? SYSTEM, "user.link.adopt", "system", "sync", { linked });

  const losing = plans.filter((p) => p.remove.length || p.losesApps.length).length;
  const guard = syncGuard({ portalGrants: members.n + grants.n, checked: ids.size, losing, force: opts.force });
  if (guard.ok) {
    for (const p of plans) {
      try {
        await applyPlan(auth0, p);
      } catch (e) {
        failed.push({ userId: p.userId, error: errorText(e) });
      }
    }
  }
  const result: SyncResult = {
    at: new Date().toISOString(),
    applied: guard.ok,
    blockedReason: guard.ok ? undefined : guard.reason,
    checked: ids.size,
    drift: plans.map(({ userId, email, add, remove, losesApps }) => ({ userId, email, add, remove, losesApps })),
    failed,
  };
  await writeAudit(db, opts.actor ?? SYSTEM, guard.ok ? "sync.run" : "sync.blocked", "system", "sync", {
    ...result,
    force: Boolean(opts.force),
  });
  return result;
}

/** Entry point for the Worker's scheduled() handler. */
export async function runScheduled(env: Env, cron: string) {
  const db = getDb(env.DB);
  const auth0 = new Auth0(env);
  // Keeps the login action's copy of the approval rules right, e.g. after its client was made again.
  await pushActivationRules(db, auth0).catch((e) => console.error(`activation rules not sent to Auth0: ${e}`));
  const usage = await collectUsage(db, auth0, env).catch((e) => {
    console.error(`usage not collected: ${e}`);
    return null;
  });
  const lifetimes = await applyTokenLifetime(db, auth0, env).catch((e) => {
    console.error(`token lifetime not applied: ${e}`);
    return null;
  });
  // Keeps Auth0's API access policies and each application's own grant as the setting says.
  const apiAccess = await applyApiAccessPolicy(db, auth0, env).catch((e) => {
    console.error(`API access policy not applied: ${e}`);
    return null;
  });
  const expired = await expireAccess(db, auth0);
  const invited = await applyPendingInvites(db, auth0);
  const sync = cron === DAILY_CRON ? await syncAll(db, auth0) : null;
  console.log(
    JSON.stringify({
      job: cron,
      usage,
      lifetimes,
      apiAccess,
      expired,
      invited,
      sync: sync && { applied: sync.applied, drift: sync.drift.length, failed: sync.failed.length },
    }),
  );
}
