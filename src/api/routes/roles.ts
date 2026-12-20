/**
 * Roles, for people with the portal's roles:* permissions: every role, whichever application it
 * belongs to. An application's owner manages that application's roles under
 * /api/applications/:key/roles instead (routes/applications.ts). Both use src/api/role-ops.ts.
 */
import { count } from "drizzle-orm";
import { Hono } from "hono";
import { groupRoles, roleApplications, userRoles } from "../../db";
import { P } from "../../shared/permissions";
import { type AppEnv, can, requirePermission } from "../context";
import { assignRole, createRole, deleteRole, roleDetail, unassignRole, updateRole } from "../role-ops";
import { jsonBody, str } from "../validate";
import { listApplications } from "./applications";

export { ADMIN_ROLE } from "../role-ops";

const route = new Hono<AppEnv>();

route.get("/", requirePermission(P.rolesRead), async (c) => {
  const db = c.get("db");
  const [roles, [byGroup, byUser, scoped]] = await Promise.all([
    c.get("auth0").roles(),
    db.batch([
      db.select({ roleId: groupRoles.roleId, n: count() }).from(groupRoles).groupBy(groupRoles.roleId),
      db.select({ roleId: userRoles.roleId, n: count() }).from(userRoles).groupBy(userRoles.roleId),
      db.select().from(roleApplications),
    ]),
  ]);
  const groupCount = new Map(byGroup.map((r) => [r.roleId, r.n]));
  const userCount = new Map(byUser.map((r) => [r.roleId, r.n]));
  const appOf = new Map(scoped.map((r) => [r.roleId, r.appKey]));
  return c.json(
    roles
      .map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description ?? "",
        /** The application the role belongs to; null for a combination role. */
        app: appOf.get(r.id) ?? null,
        groups: groupCount.get(r.id) ?? 0,
        directUsers: userCount.get(r.id) ?? 0,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
});

/** Every application's permissions, for the role editor (no applications:read needed). */
route.get("/catalog", requirePermission(P.rolesRead), async (c) =>
  c.json(
    (await listApplications(c.get("auth0"))).map((a) => ({ key: a.key, name: a.name, permissions: a.permissions })),
  ),
);

route.get("/:id", requirePermission(P.rolesRead), async (c) =>
  c.json(
    await roleDetail(c, c.req.param("id"), {
      canEdit: can(c.get("caller"), P.rolesWrite),
      canGrant: can(c.get("caller"), P.rolesAssign),
    }),
  ),
);

/** Body: { name, description?, permissions?, app? }. With `app` the role belongs to that application. */
route.post("/", requirePermission(P.rolesWrite), async (c) => {
  const b = await jsonBody(c);
  return c.json(await createRole(c, b, str(b, "app") ?? null), 201);
});

route.patch("/:id", requirePermission(P.rolesWrite), async (c) =>
  c.json(await updateRole(c, c.req.param("id"), await jsonBody(c), { rescope: true })),
);

route.delete("/:id", requirePermission(P.rolesWrite), async (c) => {
  const failed = await deleteRole(c, c.req.param("id"));
  return failed.length ? c.json({ failed }, 207) : c.body(null, 204);
});

/** Gives the role to one group or one person (role-ops.assignRole). */
route.post("/:id/assignments", requirePermission(P.rolesAssign), async (c) =>
  c.json(await assignRole(c, c.req.param("id")), 201),
);

route.delete("/:id/assignments", requirePermission(P.rolesAssign), async (c) => {
  const failed = await unassignRole(c, c.req.param("id"));
  return failed.length ? c.json({ failed }, 207) : c.body(null, 204);
});

export default route;
