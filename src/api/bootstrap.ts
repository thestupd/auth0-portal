/**
 * First-run administrator. Lets the person named in BOOTSTRAP_ADMIN_EMAIL grant
 * themselves the "IAM Administrator" role, but only while nobody holds it yet
 * (directly or through a group). Afterwards administrators are managed in the UI.
 */

import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { userRoles } from "../db";
import type { AppEnv } from "./context";
import { reconcileUser, usersOfRoles } from "./reconcile";
import { ADMIN_ROLE } from "./routes/roles";

async function adminRoleId(c: Context<AppEnv>) {
  return (await c.get("auth0").roles()).find((r) => r.name === ADMIN_ROLE)?.id;
}

async function callerEmail(c: Context<AppEnv>) {
  const caller = c.get("caller");
  return (caller.email ?? (await c.get("auth0").user(caller.sub)).email ?? "").toLowerCase();
}

export async function canClaimAdmin(c: Context<AppEnv>) {
  if (c.get("caller").service) return false;
  const wanted = c.env.BOOTSTRAP_ADMIN_EMAIL.trim().toLowerCase();
  if (!wanted || (await callerEmail(c)) !== wanted) return false;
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
