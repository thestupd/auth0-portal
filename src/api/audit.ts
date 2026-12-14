import type { Context } from "hono";
import { auditLog, type Db } from "../db";
import type { AppEnv } from "./context";

export type AuditTarget = "user" | "group" | "role" | "application" | "system";
export type Actor = { id: string; email: string | null };

/** Actor for changes made by the scheduled job rather than a person. */
export const SYSTEM: Actor = { id: "system", email: "Scheduled job" };

export async function writeAudit(
  db: Db,
  actor: Actor,
  action: string,
  targetType: AuditTarget,
  targetId: string,
  detail?: Record<string, unknown>,
) {
  await db
    .insert(auditLog)
    .values({ actorId: actor.id, actorEmail: actor.email, action, targetType, targetId, detail: detail ?? null });
}

export async function audit(
  c: Context<AppEnv>,
  action: string,
  targetType: AuditTarget,
  targetId: string,
  detail?: Record<string, unknown>,
) {
  const caller = c.get("caller");
  await writeAudit(c.get("db"), { id: caller.sub, email: caller.email }, action, targetType, targetId, detail);
}
