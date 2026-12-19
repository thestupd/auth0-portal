/**
 * First-run administrator. Lets the person named in BOOTSTRAP_ADMIN_EMAIL grant
 * themselves the "IAM Administrator" role, but only:
 *   - with that email verified on their Auth0 account (read from Auth0, never from the token alone:
 *     a password sign-up with someone else's address must not become administrator);
 *   - while nobody holds the role (directly or through a group);
 *   - once per address: after it has claimed the role, the same address never can again, so losing
 *     every administrator later does not reopen the claim to it. To recover, set BOOTSTRAP_ADMIN_EMAIL
 *     to another address (see README, "First administrator").
 * Afterwards administrators are managed in the UI.
 */

import { and, eq, sql } from "drizzle-orm";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { auditLog, userRoles } from "../db";
import type { AppEnv } from "./context";
import { reconcileUser, usersOfRoles } from "./reconcile";
import { ADMIN_ROLE } from "./routes/roles";

export const CLAIM_ACTION = "bootstrap.claim-admin";

async function adminRoleId(c: Context<AppEnv>) {
  return (await c.get("auth0").roles()).find((r) => r.name === ADMIN_ROLE)?.id;
}

const wantedEmail = (c: Context<AppEnv>) => (c.env.BOOTSTRAP_ADMIN_EMAIL ?? "").trim().toLowerCase();

async function claimedBefore(c: Context<AppEnv>, email: string) {
  const [row] = await c
    .get("db")
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.action, CLAIM_ACTION), sql`lower(${auditLog.actorEmail}) = ${email}`))
    .limit(1);
  return Boolean(row);
}

export async function canClaimAdmin(c: Context<AppEnv>) {
  const caller = c.get("caller");
  if (caller.service) return false;
  const wanted = wantedEmail(c);
  // Cheap checks first: this runs on every /me. Only the named person goes on to the Auth0 read.
  if (!wanted || caller.email?.toLowerCase() !== wanted) return false;
  if (await claimedBefore(c, wanted)) return false;
  const user = await c.get("auth0").user(caller.sub);
  if (!user.email_verified || user.email?.toLowerCase() !== wanted) return false;
  const roleId = await adminRoleId(c);
  return Boolean(roleId) && (await usersOfRoles(c.get("db"), [roleId as string])).length === 0;
}

export async function claimAdmin(c: Context<AppEnv>) {
  if (!(await canClaimAdmin(c))) throw new HTTPException(403, { message: "Administrator can no longer be claimed" });
  const roleId = (await adminRoleId(c)) as string;
  const db = c.get("db");
  const userId = c.get("caller").sub;
  await db.insert(userRoles).values({ userId, roleId }).onConflictDoNothing();
  await reconcileUser(db, c.get("auth0"), userId);
  return roleId;
}
