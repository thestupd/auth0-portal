import { describe, expect, it } from "vitest";
import type { Db } from "../db";
import type { Auth0, User } from "./auth0";
import { currentRolesByUser, planUser, planUsers, reconcileUsers } from "./reconcile";

/** Finds a user id string anywhere inside drizzle's (circular) query objects. */
function findUserId(value: unknown, seen = new Set<unknown>()): string | undefined {
  if (typeof value === "string") return /^(google-oauth2|auth0)\|/.test(value) ? value : undefined;
  if (!value || typeof value !== "object" || seen.has(value)) return undefined;
  seen.add(value);
  for (const v of Object.values(value)) {
    const hit = findUserId(v, seen);
    if (hit) return hit;
  }
  return undefined;
}

/** Fake D1: every query builder chain is accepted; batch() answers from `desired` per user id. */
function fakeDb(desired: Record<string, { roles: string[]; groups: string[] }>): Db {
  let lastUser = "";
  const chain: unknown = new Proxy(() => chain, {
    get: (_t, prop) => (prop === "then" ? undefined : chain),
    apply: (_t, _this, args) => {
      const id = findUserId(args);
      if (id) lastUser = id;
      return chain;
    },
  });
  return new Proxy({} as Db, {
    get: (_t, prop) =>
      prop === "batch"
        ? async () => {
            const d = desired[lastUser] ?? { roles: [], groups: [] };
            return [d.roles.map((roleId) => ({ roleId })), [], d.groups.map((name) => ({ name }))];
          }
        : chain,
  });
}

/** Fake Auth0 that records every call. */
function fakeAuth0(users: User[], rolesOf: Record<string, string[]>) {
  const calls: string[] = [];
  const roleIds = [...new Set(Object.values(rolesOf).flat())];
  const log =
    <A extends unknown[], R>(name: (...a: A) => string, fn: (...a: A) => R) =>
    async (...a: A) => {
      calls.push(name(...a));
      return fn(...a);
    };
  const auth0 = {
    calls,
    roles: log(
      () => "roles",
      () => roleIds.map((id) => ({ id, name: id })),
    ),
    roleUsers: log(
      (id: string) => `roleUsers ${id}`,
      (id: string) => users.filter((u) => rolesOf[u.user_id]?.includes(id)),
    ),
    rolePermissions: log(
      (id: string) => `rolePermissions ${id}`,
      (id: string) => [{ permission_name: "access", resource_server_identifier: `api://${id}-app` }],
    ),
    user: log(
      (id: string) => `user ${id}`,
      (id: string) => users.find((u) => u.user_id === id) as User,
    ),
    userRoles: log(
      (id: string) => `userRoles ${id}`,
      (id: string) => (rolesOf[id] ?? []).map((r) => ({ id: r })),
    ),
    usersById: log(
      (ids: string[]) => `usersById ${ids.length}`,
      (ids: string[]) => new Map(users.filter((u) => ids.includes(u.user_id)).map((u) => [u.user_id, u])),
    ),
    call: log(
      (method: string, path: string) => `${method} ${path}`,
      () => null,
    ),
  };
  return auth0 as unknown as Auth0 & { calls: string[] };
}

const people = Array.from({ length: 12 }, (_, i) => ({
  user_id: `google-oauth2|${i}`,
  email: `u${i}@x.com`,
  app_metadata: { groups: ["eng"], apps: ["r1-app"] },
}));
const desired = Object.fromEntries(people.map((u) => [u.user_id, { roles: ["r1"], groups: ["eng"] }]));

describe("bulk planning", () => {
  it("plans the same as one by one", async () => {
    const rolesOf = { ...Object.fromEntries(people.map((u) => [u.user_id, ["r1"]])), "google-oauth2|3": ["r1", "r9"] };
    const auth0 = fakeAuth0(people, rolesOf);
    const db = fakeDb(desired);
    const ids = people.map((u) => u.user_id);
    const { plans } = await planUsers(db, auth0, ids, {
      rolesByUser: await currentRolesByUser(auth0),
      metadata: "search",
    });
    for (const id of ids) expect(plans.get(id)).toEqual(await planUser(db, auth0, id));
    expect(plans.get("google-oauth2|3")?.remove).toEqual(["r9"]);
  });

  it("uses far fewer Auth0 reads than one by one", async () => {
    const rolesOf = Object.fromEntries(people.map((u) => [u.user_id, ["r1"]]));
    const auth0 = fakeAuth0(people, rolesOf);
    const db = fakeDb(desired);
    await planUsers(
      db,
      auth0,
      people.map((u) => u.user_id),
      {
        rolesByUser: await currentRolesByUser(auth0),
        metadata: "search",
      },
    );
    const reads = auth0.calls.filter((c) => !c.startsWith("rolePermissions")).length;
    expect(reads).toBe(3); // roles, roleUsers r1, one usersById for 12 users (vs 24 one by one)
  });

  it("leaves users the search does not return for one-by-one planning", async () => {
    const auth0 = fakeAuth0(people.slice(0, 2), {});
    const { plans } = await planUsers(fakeDb(desired), auth0, ["google-oauth2|0", "auth0|gone"], {
      rolesByUser: new Map(),
      metadata: "search",
    });
    expect([...plans.keys()]).toEqual(["google-oauth2|0"]);
  });

  it("reconciles a big group with role lists read once per role", async () => {
    const auth0 = fakeAuth0(people, {}); // nobody has r1 in Auth0 yet
    const failed = await reconcileUsers(
      fakeDb(desired),
      auth0,
      people.map((u) => u.user_id),
    );
    expect(failed).toEqual([]);
    expect(auth0.calls.filter((c) => c.startsWith("userRoles"))).toEqual([]);
    expect(auth0.calls.filter((c) => c.startsWith("POST")).length).toBe(12);
  });
});
