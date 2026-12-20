import { and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { auditLog, invites } from "../db";
import { gapsOf } from "../setup/runtime";
import { P } from "../shared/permissions";
import { actorOf, audit } from "./audit";
import { CLAIM_ACTION, canClaimAdmin, claimAdmin } from "./bootstrap";
import { type AppEnv, authenticate, requirePermission } from "./context";
import { ownedAppKeys } from "./grants";
import { applyInvitesFor, syncAll } from "./jobs";
import applications, { listApplications } from "./routes/applications";
import groups from "./routes/groups";
import roles from "./routes/roles";
import users, { userAccess } from "./routes/users";

const api = new Hono<AppEnv>().basePath("/api");

api.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: "Internal error" }, 500);
});

/** Public: what the browser needs to start sign-in, or that the deployment still needs /setup. */
api.get("/config", async (c) => {
  if ((await gapsOf(c.env)).length) return c.json({ setup: true });
  return c.json({
    domain: c.env.AUTH0_LOGIN_DOMAIN,
    clientId: c.env.AUTH0_SPA_CLIENT_ID,
    audience: c.env.AUTH0_AUDIENCE,
  });
});

api.use("/*", authenticate);

/** The caller's own access, plus the applications they can launch. */
api.get("/me", async (c) => {
  const caller = c.get("caller");
  if (caller.service) throw new HTTPException(403, { message: "A service account has no portal profile" });
  // First visit after being invited: turn invites into memberships. Only for the
  // verified email Auth0 holds for this account, never the token's claim alone.
  if (caller.email) {
    const db = c.get("db");
    const pending = await db
      .select({ email: invites.email })
      .from(invites)
      .where(eq(invites.email, caller.email.toLowerCase()))
      .limit(1);
    if (pending.length) {
      const user = await c.get("auth0").user(caller.sub);
      if (user.email_verified && user.email?.toLowerCase() === caller.email.toLowerCase())
        await applyInvitesFor(db, c.get("auth0"), caller.sub, user.email, { id: caller.sub, email: caller.email });
    }
  }
  const me = await userAccess(c, caller.sub, { full: false });
  const launchable = (await listApplications(c.get("auth0"))).flatMap((a) =>
    a.client?.launchUrl && me.apps.includes(a.key)
      ? [{ key: a.key, name: a.name, description: a.client.description, launchUrl: a.client.launchUrl }]
      : [],
  );
  return c.json({
    ...me,
    portalPermissions: [...caller.permissions].sort(),
    // Applications whose roles this person may give and take away (src/api/grants.ts).
    ownedApps: (await ownedAppKeys(c)).sort(),
    launchable,
    canClaimAdmin: await canClaimAdmin(c),
  });
});

/** First-run only: BOOTSTRAP_ADMIN_EMAIL becomes administrator while no administrator exists. */
api.post("/me/claim-admin", async (c) => {
  const roleId = await claimAdmin(c);
  // This entry is also what keeps the address from claiming again (bootstrap.ts).
  await audit(c, CLAIM_ACTION, "user", c.get("caller").sub, { roleId });
  return c.json({ ok: true });
});

/** Last full sync (scheduled or manual), for the Audit page's status card. */
api.get("/sync", requirePermission(P.auditRead), async (c) => {
  const [last] = await c
    .get("db")
    .select()
    .from(auditLog)
    .where(inArray(auditLog.action, ["sync.run", "sync.blocked"]))
    .orderBy(desc(auditLog.id))
    .limit(1);
  return c.json(last ? { at: last.at, actor: last.actorEmail ?? last.actorId, ...last.detail } : null);
});

/** Runs the full drift sync now. `force` overrides the mass-removal guard (never the empty-database one). */
api.post("/sync", requirePermission(P.rolesAssign), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { force?: unknown };
  const caller = c.get("caller");
  return c.json(
    await syncAll(c.get("db"), c.get("auth0"), {
      force: body.force === true,
      actor: actorOf(caller),
    }),
  );
});

api.route("/applications", applications);
api.route("/roles", roles);
api.route("/users", users);
api.route("/groups", groups);

api.get("/audit", requirePermission(P.auditRead), async (c) => {
  const page = Math.max(0, Number(c.req.query("page") ?? 0) || 0);
  const type = c.req.query("targetType");
  const target = c.req.query("targetId");
  const rows = await c
    .get("db")
    .select()
    .from(auditLog)
    .where(and(type ? eq(auditLog.targetType, type) : undefined, target ? eq(auditLog.targetId, target) : undefined))
    .orderBy(desc(auditLog.id))
    .limit(51)
    .offset(page * 50);
  return c.json({
    page,
    hasMore: rows.length > 50,
    entries: rows.slice(0, 50).map((r) => ({
      id: r.id,
      at: r.at,
      actor: r.actorEmail ?? r.actorId,
      action: r.action,
      targetType: r.targetType,
      targetId: r.targetId,
      detail: r.detail,
    })),
  });
});

export default api as unknown as {
  fetch: (req: Request, env: Env, ctx: ExecutionContext) => Promise<Response> | Response;
};
