import type { Context } from "hono";
import { auditLog, type Db } from "../db";
import type { AppEnv, Caller } from "./context";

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

/** The audit actor for an API caller. A service account is recorded by its client name. */
export const actorOf = (caller: Caller): Actor => ({
  id: caller.sub,
  email: caller.service ? `${caller.service.name} (service account)` : caller.email,
});

export async function audit(
  c: Context<AppEnv>,
  action: string,
  targetType: AuditTarget,
  targetId: string,
  detail?: Record<string, unknown>,
) {
  await writeAudit(c.get("db"), actorOf(c.get("caller")), action, targetType, targetId, detail);
}
