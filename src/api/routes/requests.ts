/**
 * Access requests: asking for an application's role instead of waiting to be given it.
 *
 * Turned on in the portal's settings. An application's owner marks which of its roles can be asked
 * for; anyone signed in then asks, with a reason, for one of three subjects:
 *
 *   user     themselves, optionally until an end date
 *   group    a group they own (every member gets the role)
 *   service  a service account of an application they manage: on approval it may call the role's
 *            application with the permissions the role holds at that moment (a client grant on
 *            that API; later changes to the role do not follow)
 *   application  an application they manage, as itself: the same, for its own client id and secret
 *   delegated    an application they manage, acting for whoever is signed in to it (api-access.ts)
 *
 * Whoever could give the role directly decides: the owner of the role's application, or the portal
 * permissions for it (policy.ts decidesByPermission). Approving does exactly what giving it by hand
 * does. The requester may cancel while it waits. Only application roles can be requested, never the
 * portal's own permissions.
 */
import { and, desc, eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { accessRequests, groupMembers, groupRoles, groups, roleApplications, userRoles } from "../../db";
import { audienceOf, P, PORTAL_APP } from "../../shared/permissions";
import { allowClientCredentials, clientOr400, grantOf, setGrant } from "../api-access";
import { audit } from "../audit";
import { type AppEnv, can } from "../context";
import { assertMayGrantRoles, ownable, ownedAppKeys } from "../grants";
import {
  decidesByPermission,
  grantedScopes,
  grantSubject,
  isActive,
  isPublicClient,
  PENDING_REQUEST_LIMIT,
  parseExpiry,
  type RequestKind,
} from "../policy";
import { portalSettings } from "../portal-settings";
import { groupMemberIds, reconcileUser, reconcileUsers } from "../reconcile";
import { findAccount, PUBLIC_CANNOT } from "../service-accounts";
import { bad, jsonBody, str } from "../validate";
import { listApplications } from "./applications";

type Row = typeof accessRequests.$inferSelect;

const KINDS: readonly RequestKind[] = ["user", "group", "service", "application", "delegated"];

const route = new Hono<AppEnv>();

async function assertEnabled(c: Context<AppEnv>) {
  if (!(await portalSettings(c.get("db"))).accessRequests)
    throw new HTTPException(403, {
      message: "Access requests are turned off: an administrator can turn them on in Settings",
    });
}

/** Whether the caller decides requests for this application's roles. */
const decides = (c: Context<AppEnv>, owned: string[], r: Pick<Row, "kind" | "appKey">) =>
  owned.includes(r.appKey) || decidesByPermission(r.kind, (p) => c.get("caller").permissions.has(p));

const view = (c: Context<AppEnv>, owned: string[], r: Row) => ({
  ...r,
  mine: r.requesterId === c.get("caller").sub,
  canDecide: r.status === "pending" && decides(c, owned, r),
});

/** The caller's own requests, and the ones waiting for them to decide. */
route.get("/", async (c) => {
  const db = c.get("db");
  const caller = c.get("caller");
  const owned = await ownedAppKeys(c);
  const [mine, pending] = await db.batch([
    db
      .select()
      .from(accessRequests)
      .where(eq(accessRequests.requesterId, caller.sub))
      .orderBy(desc(accessRequests.createdAt))
      .limit(100),
    db
      .select()
      .from(accessRequests)
      .where(eq(accessRequests.status, "pending"))
      .orderBy(desc(accessRequests.createdAt))
      .limit(500),
  ]);
  return c.json({
    enabled: (await portalSettings(db)).accessRequests,
    mine: mine.map((r) => view(c, owned, r)),
    inbox: pending.filter((r) => decides(c, owned, r)).map((r) => view(c, owned, r)),
  });
});

/** What can be asked for: each application's requestable roles. */
route.get("/catalog", async (c) => {
  await assertEnabled(c);
  const auth0 = c.get("auth0");
  const rows = await c.get("db").select().from(roleApplications).where(eq(roleApplications.requestable, true));
  const [roles, apps] = await Promise.all([auth0.roles(), listApplications(auth0)]);
  const out = [];
  for (const app of apps) {
    const own = rows
      .filter((r) => r.appKey === app.key)
      .map((r) => roles.find((x) => x.id === r.roleId))
      .filter((r) => r !== undefined)
      .map((r) => ({ id: r.id, name: r.name, description: r.description ?? "" }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (own.length && ownable(c.env, app.key)) out.push({ key: app.key, name: app.name, roles: own });
  }
  return c.json(out);
});

/**
 * Asks for a role. Body: { roleId, reason, kind, and for a person ("user") expiresAt?, for a
 * "group" groupId, for a "service" account app + clientId, for an "application" itself or one
 * acting for its signed-in users ("delegated") app }.
 */
route.post("/", async (c) => {
  await assertEnabled(c);
  const caller = c.get("caller");
  const db = c.get("db");
  const auth0 = c.get("auth0");
  const b = await jsonBody(c);
  const roleId = str(b, "roleId", { required: true, max: 100 }) as string;
  const reason = str(b, "reason", { required: true, max: 500 }) as string;
  const kind = str(b, "kind", { required: true }) as RequestKind;
  if (!KINDS.includes(kind)) return bad(`kind must be one of ${KINDS.join(", ")}`);

  const scope = await db.query.roleApplications.findFirst({ where: eq(roleApplications.roleId, roleId) });
  const role = (await auth0.roles()).find((r) => r.id === roleId);
  if (!scope?.requestable || !role || !ownable(c.env, scope.appKey))
    throw new HTTPException(404, { message: "That role cannot be requested" });

  let subject: { id: string; label: string; app: string | null };
  let expiresAt: string | null = null;
  if (kind === "user") {
    if (caller.service) bad("A service account asks with kind service, for itself or another service account");
    try {
      expiresAt = parseExpiry(b.expiresAt);
    } catch (e) {
      return bad(`End date ${(e as Error).message}`);
    }
    const held = await db.query.userRoles.findFirst({
      where: and(eq(userRoles.userId, caller.sub), eq(userRoles.roleId, roleId)),
    });
    if (held && isActive(held.expiresAt) && !held.expiresAt) bad(`You already hold ${role.name}`);
    subject = { id: caller.sub, label: caller.email ?? caller.sub, app: null };
  } else if (kind === "group") {
    const groupId = str(b, "groupId", { required: true, max: 100 }) as string;
    const g = await db.query.groups.findFirst({ where: eq(groups.id, groupId) });
    if (!g) throw new HTTPException(404, { message: "Group not found" });
    const m = await db.query.groupMembers.findFirst({
      where: and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, caller.sub)),
    });
    if (!can(caller, P.groupsWrite) && !(m?.isOwner && isActive(m.expiresAt)))
      throw new HTTPException(403, { message: "You can ask for a group only when you own it" });
    if (
      await db.query.groupRoles.findFirst({
        where: and(eq(groupRoles.groupId, groupId), eq(groupRoles.roleId, roleId)),
      })
    )
      bad(`${g.name} already has ${role.name}`);
    subject = { id: g.id, label: g.name, app: null };
  } else {
    const app = str(b, "app", { required: true, max: 100 }) as string;
    if (app === scope.appKey)
      bad(
        kind === "service"
          ? "A service account of this application gets its permissions on the application's page"
          : "An application needs no approval to call itself",
      );
    // Changing what a machine or an application may do is for whoever manages it.
    const manages =
      (can(caller, P.applicationsWrite) && can(caller, P.rolesAssign)) ||
      (ownable(c.env, app) && (await ownedAppKeys(c)).includes(app));
    if (!manages)
      throw new HTTPException(403, {
        message: "You can ask for an application or its service account only when you manage that application",
      });
    if (kind === "service") {
      if (app !== PORTAL_APP)
        bad("Service accounts are being retired: ask for the application itself (kind application)");
      const client = await findAccount(auth0, app, str(b, "clientId", { required: true, max: 100 }) as string);
      subject = { id: client.client_id, label: client.name, app };
    } else {
      if (kind === "delegated" && !(await portalSettings(db)).requireApiGrants)
        bad(
          "Nothing to ask for: an application may already act for its signed-in users on any other application. An administrator can require approval in Settings.",
        );
      const from = (await listApplications(auth0)).find((a) => a.key === app);
      if (!from) throw new HTTPException(404, { message: `Application ${app} not found` });
      if (!from.client) clientOr400(undefined, app);
      if (kind === "application" && from.client && isPublicClient(from.client.type)) bad(PUBLIC_CANNOT);
      subject = { id: from.client?.clientId as string, label: from.name, app };
    }
  }

  const waiting = await db
    .select()
    .from(accessRequests)
    .where(and(eq(accessRequests.requesterId, caller.sub), eq(accessRequests.status, "pending")));
  if (waiting.some((r) => r.kind === kind && r.subjectId === subject.id && r.roleId === roleId))
    bad("You already asked for this: it is waiting for a decision");
  if (waiting.length >= PENDING_REQUEST_LIMIT)
    bad(`You have ${waiting.length} requests waiting, the most allowed. Cancel one or wait for a decision.`);

  const id = crypto.randomUUID();
  await db.insert(accessRequests).values({
    id,
    kind,
    subjectId: subject.id,
    subjectLabel: subject.label,
    subjectApp: subject.app,
    roleId,
    roleName: role.name,
    appKey: scope.appKey,
    reason,
    expiresAt,
    requesterId: caller.sub,
    requesterEmail: caller.email,
  });
  await audit(c, "request.create", "role", roleId, {
    request: id,
    kind,
    for: subject.label,
    app: scope.appKey,
    reason,
  });
  return c.json({ id }, 201);
});

async function pendingOr404(c: Context<AppEnv>, id: string) {
  const r = await c.get("db").query.accessRequests.findFirst({ where: eq(accessRequests.id, id) });
  if (!r) throw new HTTPException(404, { message: "Request not found" });
  if (r.status !== "pending") bad(`This request was already ${r.status}`);
  return r;
}

async function assertDecides(c: Context<AppEnv>, r: Row) {
  if (!decides(c, await ownedAppKeys(c), r))
    throw new HTTPException(403, {
      message: `Only the owner of ${r.appKey} or someone who may give its roles decides this request`,
    });
}

/** Marks it decided, unless someone else got there first. */
async function close(c: Context<AppEnv>, r: Row, status: "approved" | "denied" | "cancelled", note: string) {
  const done = await c
    .get("db")
    .update(accessRequests)
    .set({ status, note, decidedBy: c.get("caller").email ?? c.get("caller").sub, decidedAt: new Date().toISOString() })
    .where(and(eq(accessRequests.id, r.id), eq(accessRequests.status, "pending")))
    .returning({ id: accessRequests.id });
  if (!done.length) bad("This request was already decided");
}

/** Approves: gives the role as asked. Body: { note? }. */
route.post("/:id/approve", async (c) => {
  const r = await pendingOr404(c, c.req.param("id"));
  await assertDecides(c, r);
  const note = str(await jsonBody(c), "note", { max: 500 }) ?? "";
  const db = c.get("db");
  const auth0 = c.get("auth0");
  // The role must still be this application's: it may have been moved or deleted since.
  const scope = await db.query.roleApplications.findFirst({ where: eq(roleApplications.roleId, r.roleId) });
  if (scope?.appKey !== r.appKey || !(await auth0.roles()).some((x) => x.id === r.roleId))
    bad(`${r.roleName} is no longer a role of ${r.appKey}. Deny this request.`);

  // As when giving it by hand: nobody passes on portal permissions they do not hold. An
  // application's role holds none, so this only bites if that rule was ever got around.
  await assertMayGrantRoles(c, [r.roleId], "Approving this request");

  // Claim it first, so two people approving at once give it once.
  await close(c, r, "approved", note);
  let failed: Awaited<ReturnType<typeof reconcileUsers>> = [];
  try {
    if (r.kind === "user") {
      if (r.expiresAt && !isActive(r.expiresAt)) bad("The end date asked for has passed. Deny this request.");
      await db
        .insert(userRoles)
        .values({ userId: r.subjectId, roleId: r.roleId, expiresAt: r.expiresAt })
        .onConflictDoUpdate({ target: [userRoles.userId, userRoles.roleId], set: { expiresAt: r.expiresAt } });
      await reconcileUser(db, auth0, r.subjectId);
      await audit(c, "user.roles.set", "user", r.subjectId, {
        added: [r.roleId],
        removed: [],
        expires: r.expiresAt ? { [r.roleId]: r.expiresAt } : {},
        request: r.id,
      });
    } else if (r.kind === "group") {
      if (!(await db.query.groups.findFirst({ columns: { id: true }, where: eq(groups.id, r.subjectId) })))
        bad("That group no longer exists. Deny this request.");
      await db.insert(groupRoles).values({ groupId: r.subjectId, roleId: r.roleId }).onConflictDoNothing();
      failed = await reconcileUsers(db, auth0, await groupMemberIds(db, r.subjectId));
      await audit(c, "group.roles.set", "group", r.subjectId, { added: [r.roleId], removed: [], request: r.id });
    } else {
      const audience = audienceOf(r.appKey);
      if (r.kind === "service") await findAccount(auth0, r.subjectApp as string, r.subjectId);
      else {
        // Still that application's own client: it may have been deleted and made again since.
        const from = (await listApplications(auth0)).find((a) => a.key === r.subjectApp);
        if (from?.client?.clientId !== r.subjectId)
          bad(`${r.subjectApp} no longer has the sign-in client this was asked for. Deny this request.`);
        if (r.kind === "application" && isPublicClient(from.client.type))
          bad(`${r.subjectApp}'s client is now public and cannot call as itself. Deny this request.`);
      }
      const subject = grantSubject(r.kind);
      const grant = await grantOf(auth0, audience, r.subjectId, subject);
      const { scope: wanted, added } = grantedScopes(
        grant?.scope ?? [],
        await auth0.rolePermissions(r.roleId),
        audience,
      );
      // To call as itself, the application's client must be allowed to ask for a token that way.
      if (r.kind === "application") await allowClientCredentials(auth0, r.subjectId);
      await setGrant(auth0, audience, r.subjectId, subject, wanted, grant);
      await audit(c, "external-access.grant", "application", r.appKey, {
        clientId: r.subjectId,
        from: r.subjectApp,
        kind: r.kind,
        added,
        request: r.id,
      });
    }
  } catch (e) {
    // Nothing was given: leave it waiting, to approve again or deny.
    await db
      .update(accessRequests)
      .set({ status: "pending", note: "", decidedBy: null, decidedAt: null })
      .where(eq(accessRequests.id, r.id));
    throw e;
  }
  await audit(c, "request.approve", "role", r.roleId, { request: r.id, kind: r.kind, for: r.subjectLabel, note });
  return c.json({ ok: true, failed });
});

/** Denies. Body: { note? }. */
route.post("/:id/deny", async (c) => {
  const r = await pendingOr404(c, c.req.param("id"));
  await assertDecides(c, r);
  const note = str(await jsonBody(c), "note", { max: 500 }) ?? "";
  await close(c, r, "denied", note);
  await audit(c, "request.deny", "role", r.roleId, { request: r.id, kind: r.kind, for: r.subjectLabel, note });
  return c.json({ ok: true });
});

/** The requester withdraws a request that is still waiting. */
route.delete("/:id", async (c) => {
  const r = await pendingOr404(c, c.req.param("id"));
  if (r.requesterId !== c.get("caller").sub)
    throw new HTTPException(403, { message: "Only whoever asked can cancel a request" });
  await close(c, r, "cancelled", "");
  await audit(c, "request.cancel", "role", r.roleId, { request: r.id, kind: r.kind, for: r.subjectLabel });
  return c.body(null, 204);
});

export default route;
