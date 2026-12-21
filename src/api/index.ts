import { and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { auditLog, type Db, invites } from "../db";
import { gapsOf, reapplyIfStale, settingsChanged } from "../setup/runtime";
import { BRANDING, branding, parseBranding } from "../shared/branding";
import { P } from "../shared/permissions";
import { VERSION } from "../shared/version";
import { pushActivationRules } from "./activation";
import { applyApiAccessPolicy } from "./api-access";
import { actorOf, audit } from "./audit";
import { CLAIM_ACTION, canClaimAdmin, claimAdmin } from "./bootstrap";
import { type AppEnv, authenticate, requirePermission } from "./context";
import { ownedAppKeys } from "./grants";
import { applyInvitesFor, syncAll } from "./jobs";
import { parsePortalSettings } from "./policy";
import { portalSettings, saveBranding, savePortalSettings, startActivation, storedBranding } from "./portal-settings";
import applications, { listApplications } from "./routes/applications";
import groups from "./routes/groups";
import requests from "./routes/requests";
import roles from "./routes/roles";
import users, { userAccess } from "./routes/users";
import { applyTokenLifetime, collectUsage, dashboard } from "./usage";

const api = new Hono<AppEnv>().basePath("/api");

api.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: "Internal error" }, 500);
});

/** Public: what the browser needs to start sign-in, or that the deployment still needs /setup. */
api.get("/config", async (c) => {
  const { appName, logoUrl } = branding();
  if ((await gapsOf(c.env)).length) return c.json({ setup: true, version: VERSION, branding: { appName, logoUrl } });
  return c.json({
    version: VERSION,
    branding: { appName, logoUrl },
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
    // What members may do themselves (Settings page): the UI offers "New application" and "New group" by it.
    selfService: await portalSettings(c.get("db")).then((s) => ({
      applications: s.selfServiceApplications,
      groups: s.selfServiceGroups,
      requests: s.accessRequests,
      /** New accounts need approval: user pages then offer Deactivate. */
      activation: s.activationRequired,
      /** Acting for signed-in users on another application needs approval: Requests then offers it. */
      apiGrants: s.requireApiGrants,
    })),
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

/**
 * The portal's settings: what members may do themselves (src/api/portal-settings.ts) and the
 * site's name and branding (src/shared/branding.ts).
 */
const settingsView = async (db: Db) => ({
  ...(await portalSettings(db)),
  /** What is stored: "" where the default applies. */
  branding: await storedBranding(db),
  /** This build's defaults, from its environment. */
  brandingDefaults: BRANDING,
});

api.get("/settings", requirePermission(P.settingsWrite), async (c) => c.json(await settingsView(c.get("db"))));

api.put("/settings", requirePermission(P.settingsWrite), async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new HTTPException(400, { message: "Expected a JSON object body" });
  let patch: ReturnType<typeof parsePortalSettings>;
  let look: ReturnType<typeof parseBranding>;
  try {
    patch = parsePortalSettings(body);
    look = body.branding === undefined ? {} : parseBranding(body.branding);
  } catch (e) {
    throw new HTTPException(400, { message: (e as Error).message });
  }
  const db = c.get("db");
  const { brandingDefaults: _, ...before } = await settingsView(db);
  await savePortalSettings(db, patch);
  // Approval counts from now: accounts that exist already keep signing in.
  if (patch.activationRequired && !before.activationRequired) await startActivation(db);
  await saveBranding(db, look);
  await settingsChanged(c.env.DB);
  const { brandingDefaults: __, ...after } = await settingsView(db);
  await audit(c, "settings.update", "system", "settings", { from: before, to: after });
  // A new token lifetime goes to every application's API now.
  if (patch.tokenLifetimeDays !== undefined && patch.tokenLifetimeDays !== before.tokenLifetimeDays)
    await applyTokenLifetime(db, c.get("auth0"), c.env).catch((e) => {
      throw new HTTPException(502, {
        message: `Saved, but Auth0 could not be given the new token lifetime. It is applied again within the hour. (${e instanceof Error ? e.message : e})`,
      });
    });
  // Who may get application tokens for signed-in users is Auth0's to enforce: tell it now.
  if (patch.requireApiGrants !== undefined && patch.requireApiGrants !== before.requireApiGrants)
    await applyApiAccessPolicy(db, c.get("auth0"), c.env).catch(async (e) => {
      // Half applied is worse than not at all: put the setting back, and Auth0 with it as far as it lets us.
      await savePortalSettings(db, { requireApiGrants: before.requireApiGrants });
      await applyApiAccessPolicy(db, c.get("auth0"), c.env).catch(() => {});
      throw new HTTPException(502, {
        message: `Auth0 did not accept the change, so approval for application access is ${before.requireApiGrants ? "still on" : "still off"}. Your Auth0 plan may not offer API access policies. (${e instanceof Error ? e.message : e})`,
      });
    });
  // The login action decides at sign-in, so it has to know. Saved either way; say so if it failed.
  if (patch.activationRequired !== undefined || patch.autoActivateDomains !== undefined)
    await pushActivationRules(db, c.get("auth0")).catch((e) => {
      if (e instanceof HTTPException) throw e;
      throw new HTTPException(502, {
        message: `Saved, but Auth0 could not be told about the approval settings, so sign-in still follows the old ones. Save again to retry. (${e instanceof Error ? e.message : e})`,
      });
    });
  // A new name or login logo also goes to Auth0 (client names, login page): apply it now rather
  // than at the next hourly run. Deployments set up with `npm run bootstrap` are left alone.
  if (
    before.branding.appName !== after.branding.appName ||
    look.loginLogoUrl !== undefined ||
    look.tenantLogoUrl !== undefined
  ) {
    const apply = reapplyIfStale(c.env).catch((e) => console.error(`Auth0 setup re-apply failed: ${e}`));
    try {
      c.executionCtx.waitUntil(apply);
    } catch {
      await apply; // no execution context (tests)
    }
  }
  return c.json({ ...after, brandingDefaults: BRANDING });
});

/** Usage and quotas (src/api/usage.ts). */
api.get("/dashboard", requirePermission(P.auditRead), async (c) =>
  c.json(await dashboard(c.get("db"), c.get("auth0"), c.env)),
);

/** Reads Auth0's logs now, without waiting for the hourly job. */
api.post("/dashboard/refresh", requirePermission(P.auditRead), async (c) => {
  const read = await collectUsage(c.get("db"), c.get("auth0"), c.env);
  return c.json({ read, ...(await dashboard(c.get("db"), c.get("auth0"), c.env)) });
});

api.route("/applications", applications);
api.route("/roles", roles);
api.route("/users", users);
api.route("/groups", groups);
api.route("/requests", requests);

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
