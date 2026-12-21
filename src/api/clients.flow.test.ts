/**
 * The portal's API run end to end, in Node, against a stand-in for Auth0: applications with several
 * clients, what each may do as itself, and one application asking another for access.
 *
 * Real here: the routes, the authorization rules, the token check and the database (the migrations,
 * in SQLite). Stood in: Auth0's Management API and signing keys (FakeAuth0 below keeps clients, APIs,
 * grants and roles in memory and answers as the calls the portal makes expect). So this shows the
 * portal asks Auth0 for the right things in the right order; it cannot show that Auth0 does with
 * them what its documentation says.
 */
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PORTAL_PERMISSIONS } from "../shared/permissions";
import { clearListCache } from "./auth0";
import api from "./index";

const TENANT = "acme.test.auth0.example";
const LOGIN = "login.acme.test";
const SPA = "portal-spa";

// --- D1 over node:sqlite: just what drizzle's D1 driver calls ---
function d1(db: DatabaseSync) {
  const prepare = (sql: string, params: SQLInputValue[] = []) => {
    const run = (arrays: boolean) => {
      const stmt = db.prepare(sql);
      stmt.setReturnArrays(arrays);
      return stmt.all(...params);
    };
    const result = () => ({ results: run(false), success: true, meta: {} });
    return {
      bind: (...p: SQLInputValue[]) => prepare(sql, p),
      all: async () => result(),
      run: async () => result(),
      raw: async () => run(true),
      first: async () => run(false)[0] ?? null,
      result,
    };
  };
  return {
    prepare: (sql: string) => prepare(sql),
    batch: async (stmts: { result: () => unknown }[]) => {
      db.exec("BEGIN");
      try {
        const out = stmts.map((s) => s.result());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

function database() {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync("drizzle")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    for (const stmt of readFileSync(`drizzle/${file}`, "utf8").split("--> statement-breakpoint"))
      if (stmt.trim()) db.exec(stmt);
  return db;
}

// --- Auth0's Management API, in memory ---
type Rec = Record<string, unknown> & { id?: string };
class FakeAuth0 {
  clients: (Rec & { client_id: string; client_secret: string })[] = [];
  servers: (Rec & { id: string; identifier: string; scopes: { value: string }[] })[] = [];
  grants: (Rec & { id: string; client_id: string; audience: string; scope: string[] })[] = [];
  roles: (Rec & { id: string; name: string; permissions: Rec[] })[] = [];
  users: Rec[] = [];
  /** Set to make Auth0 refuse API access policies, as a plan without them would. */
  refusePolicies = false;
  unknown: string[] = [];
  private n = 0;
  private id = (p: string) => `${p}_${++this.n}`;

  private page(key: string, items: unknown[], q: URLSearchParams) {
    const per = Number(q.get("per_page") ?? 50);
    const page = Number(q.get("page") ?? 0);
    return { [key]: items.slice(page * per, (page + 1) * per), total: items.length };
  }

  handle(method: string, path: string, q: URLSearchParams, body: Rec): { status: number; json?: unknown } {
    const seg = path.split("/").map(decodeURIComponent);
    const ok = (json?: unknown, status = 200) => ({ status, json });
    const missing = { status: 404, json: { message: "Not found" } };
    const [kind, id, sub] = seg;

    if (kind === "resource-servers") {
      if (method === "GET" && !id) return ok(this.page("resource_servers", this.servers, q));
      if (method === "POST") {
        const rs = { ...body, id: this.id("rs") } as FakeAuth0["servers"][number];
        this.servers.push(rs);
        return ok(rs, 201);
      }
      const rs = this.servers.find((s) => s.id === id);
      if (!rs) return missing;
      if (method === "GET") return ok(rs);
      if (method === "PATCH") {
        if (body.subject_type_authorization && this.refusePolicies)
          return { status: 400, json: { message: "Payload validation error: 'subject_type_authorization'" } };
        Object.assign(rs, body);
        return ok(rs);
      }
      if (method === "DELETE") {
        this.servers = this.servers.filter((s) => s !== rs);
        this.grants = this.grants.filter((g) => g.audience !== rs.identifier);
        return ok(undefined, 204);
      }
    }

    if (kind === "clients") {
      if (method === "GET" && !id) return ok(this.page("clients", this.clients, q));
      if (method === "POST" && !id) {
        const client = { ...body, client_id: this.id("client"), client_secret: this.id("secret") };
        this.clients.push(client as FakeAuth0["clients"][number]);
        return ok(client, 201);
      }
      const client = this.clients.find((c) => c.client_id === id);
      if (!client) return missing;
      if (sub === "rotate-secret") {
        client.client_secret = this.id("secret");
        return ok(client);
      }
      if (method === "GET") return ok(client);
      if (method === "PATCH") {
        Object.assign(client, body);
        return ok(client);
      }
      if (method === "DELETE") {
        this.clients = this.clients.filter((c) => c !== client);
        this.grants = this.grants.filter((g) => g.client_id !== id);
        return ok(undefined, 204);
      }
    }

    if (kind === "client-grants") {
      if (method === "GET") {
        const items = this.grants.filter(
          (g) =>
            (!q.get("audience") || g.audience === q.get("audience")) &&
            (!q.get("client_id") || g.client_id === q.get("client_id")),
        );
        return ok(this.page("client_grants", items, q));
      }
      if (method === "POST") {
        const subject = body.subject_type ?? "client";
        if (
          this.grants.some(
            (g) =>
              g.client_id === body.client_id &&
              g.audience === body.audience &&
              (g.subject_type ?? "client") === subject,
          )
        )
          return { status: 409, json: { message: "A grant for this client, API and subject already exists" } };
        const grant = { ...body, id: this.id("cgr") } as FakeAuth0["grants"][number];
        this.grants.push(grant);
        return ok(grant, 201);
      }
      const grant = this.grants.find((g) => g.id === id);
      if (!grant) return missing;
      if (method === "PATCH") {
        Object.assign(grant, body);
        return ok(grant);
      }
      if (method === "DELETE") {
        this.grants = this.grants.filter((g) => g !== grant);
        return ok(undefined, 204);
      }
    }

    if (kind === "roles") {
      if (method === "GET" && !id) return ok(this.page("roles", this.roles, q));
      if (method === "POST" && !id) {
        const role = { ...body, id: this.id("rol"), permissions: [] } as unknown as FakeAuth0["roles"][number];
        this.roles.push(role);
        return ok(role, 201);
      }
      const role = this.roles.find((r) => r.id === id);
      if (!role) return missing;
      if (sub === "permissions" && method === "GET") return ok(this.page("permissions", role.permissions, q));
      if (sub === "permissions" && method === "POST") {
        role.permissions.push(...(body.permissions as Rec[]));
        return ok(undefined, 201);
      }
      if (sub === "users") return ok(this.page("users", [], q));
      if (method === "GET") return ok(role);
      if (method === "PATCH") {
        Object.assign(role, body);
        return ok(role);
      }
    }

    if (kind === "connections" && method === "GET")
      return ok(this.page("connections", [{ id: "con_1", name: "google-oauth2" }], q));
    if (kind === "connections" && method === "PATCH") return ok(undefined, 204);
    if (kind === "users-by-email") return ok(this.users.filter((u) => u.email === q.get("email")));
    if (kind === "users" && id && method === "GET") return ok(this.users.find((u) => u.user_id === id) ?? {});

    this.unknown.push(`${method} ${path}`);
    return missing;
  }
}

const auth0 = new FakeAuth0();
const sqlite = database();
const env = {
  DB: d1(sqlite),
  AUTH0_DOMAIN: TENANT,
  AUTH0_LOGIN_DOMAIN: LOGIN,
  AUTH0_AUDIENCE: "api://iam-portal",
  AUTH0_SPA_CLIENT_ID: SPA,
  AUTH0_MCP_CLIENT_ID: "portal-mcp",
  AUTH0_MGMT_CLIENT_ID: "mgmt",
  AUTH0_MGMT_CLIENT_SECRET: "mgmt-secret",
  CLAIM_NAMESPACE: "https://acme.test/",
} as unknown as Env;

let sign: (claims: Record<string, unknown>) => Promise<string>;
type Who = { sub: string; email: string; permissions?: string[]; azp?: string };
const admin: Who = {
  sub: "auth0|admin",
  email: "admin@acme.test",
  permissions: PORTAL_PERMISSIONS.map((p) => p.value),
};
const ana: Who = { sub: "auth0|ana", email: "ana@acme.test" };
const ben: Who = { sub: "auth0|ben", email: "ben@acme.test" };
const cy: Who = { sub: "auth0|cy", email: "cy@acme.test" };

async function call(who: Who, method: string, path: string, body?: unknown) {
  const token = await sign({
    sub: who.sub,
    email: who.email,
    azp: who.azp ?? SPA,
    permissions: who.permissions ?? [],
  });
  const res = await (api as unknown as { request: (p: string, i: RequestInit, e: Env) => Promise<Response> }).request(
    `/api${path}`,
    {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  );
  const text = await res.text();
  // biome-ignore lint/suspicious/noExplicitAny: test answers are read loosely
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
}

const grantsOf = (clientId: string, audience: string) =>
  auth0.grants
    .filter((g) => g.client_id === clientId && g.audience === audience)
    .map((g) => ({ subject: g.subject_type ?? "client", scope: [...g.scope].sort() }));
const policyOf = (audience: string) =>
  (auth0.servers.find((s) => s.identifier === audience)?.subject_type_authorization as { user?: { policy?: string } })
    ?.user?.policy;
const fakeClient = (id: string) => auth0.clients.find((c) => c.client_id === id);

beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  sign = (claims) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(`https://${LOGIN}/`)
      .setAudience("api://iam-portal")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(privateKey);

  auth0.servers.push({
    id: "rs_portal",
    identifier: "api://iam-portal",
    name: "IAM Portal",
    scopes: PORTAL_PERMISSIONS.map((p) => ({ value: p.value })),
  });
  auth0.users.push(
    ...[admin, ana, ben, cy].map((w) => ({ user_id: w.sub, email: w.email, email_verified: true, name: w.email })),
  );

  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const json = (body: unknown, status = 200) =>
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (url.pathname === "/.well-known/jwks.json") return json({ keys: [jwk] });
    if (url.pathname === "/oauth/token") return json({ access_token: "mgmt-token", expires_in: 3600 });
    if (url.host === TENANT && url.pathname.startsWith("/api/v2/")) {
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(String(init.body)) as Rec) : {};
      const r = auth0.handle(method, url.pathname.slice("/api/v2/".length), url.searchParams, body);
      return r.status === 204 ? new Response(null, { status: 204 }) : json(r.json, r.status);
    }
    throw new Error(`Unexpected request to ${url}`);
  });
  clearListCache();
});

afterAll(() => {
  vi.unstubAllGlobals();
  sqlite.close();
});

describe("applications, their clients and access between them", () => {
  let shopSpa = "";
  let shopWorker = "";
  let billingWeb = "";
  let reader = "";

  it("refuses a token that another application's client got for the portal", async () => {
    expect((await call({ ...admin, azp: "someones-app" }, "GET", "/me")).status).toBe(401);
    expect((await call(admin, "GET", "/me")).status).toBe(200);
  });

  it("registers an application with a public client and one with a web client", async () => {
    expect((await call(admin, "PUT", "/settings", { accessRequests: true })).status).toBe(200);

    const shop = await call(admin, "POST", "/applications", {
      key: "shop",
      name: "Shop",
      createClient: true,
      clientType: "spa",
      callbacks: ["https://shop.acme.test/callback"],
    });
    expect(shop.status).toBe(201);
    expect(shop.body.client.type).toBe("spa");
    shopSpa = shop.body.client.clientId;
    expect(fakeClient(shopSpa)).toMatchObject({
      app_type: "spa",
      token_endpoint_auth_method: "none",
      web_origins: ["https://shop.acme.test"],
      grant_types: ["authorization_code", "refresh_token"],
      client_metadata: { app_identifier: "shop" },
    });

    const billing = await call(admin, "POST", "/applications", { key: "billing", name: "Billing", createClient: true });
    expect(billing.status).toBe(201);
    expect(billing.body.client.type).toBe("web");
    billingWeb = billing.body.client.clientId;

    expect(
      (await call(admin, "POST", "/applications", { key: "x", name: "X", createClient: true, clientType: "machine" }))
        .status,
    ).toBe(400);

    expect((await call(admin, "PUT", "/applications/shop/owner", { email: ana.email })).status).toBe(200);
    expect((await call(admin, "PUT", "/applications/billing/owner", { email: ben.email })).status).toBe(200);
  });

  it("lets an owner manage their own application's clients, and nobody else's", async () => {
    const list = await call(ana, "GET", "/applications/shop/clients");
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject([{ clientId: shopSpa, type: "spa", primary: true, permissions: [] }]);

    expect((await call(cy, "GET", "/applications/shop/clients")).status).toBe(403);
    expect((await call(cy, "POST", "/applications/shop/clients", { name: "sneaky", type: "machine" })).status).toBe(
      403,
    );
    expect((await call(ben, "POST", "/applications/shop/clients", { name: "sneaky", type: "machine" })).status).toBe(
      403,
    );
  });

  it("gives a public client no permissions as itself and shows it no secret", async () => {
    const put = await call(ana, "PUT", `/applications/shop/clients/${shopSpa}/permissions`, {
      permissions: ["access"],
    });
    expect(put.status).toBe(400);
    expect(put.body.error).toMatch(/no secret/);
    expect((await call(ana, "GET", `/applications/shop/clients/${shopSpa}/secret`)).status).toBe(400);
    expect((await call(ana, "GET", "/applications/shop/secret")).status).toBe(400);
    expect(grantsOf(shopSpa, "api://shop")).toEqual([]);
  });

  it("adds a machine client with chosen permissions, a secret and no sign-in", async () => {
    const unknown = await call(ana, "POST", "/applications/shop/clients", {
      name: "shop-worker",
      type: "machine",
      permissions: ["orders:delete"],
    });
    expect(unknown.status).toBe(400);
    expect(auth0.clients.some((c) => c.name === "shop-worker")).toBe(false);

    const made = await call(ana, "POST", "/applications/shop/clients", {
      name: "shop-worker",
      type: "machine",
      description: "Nightly export",
      permissions: ["access"],
    });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ type: "machine", permissions: ["access"] });
    shopWorker = made.body.clientId;
    expect(fakeClient(shopWorker)).toMatchObject({
      app_type: "non_interactive",
      grant_types: ["client_credentials"],
      client_metadata: { service_account_for: "shop" },
    });
    expect(fakeClient(shopWorker)?.client_metadata).not.toHaveProperty("app_identifier");
    expect(grantsOf(shopWorker, "api://shop")).toEqual([{ subject: "client", scope: ["access"] }]);

    const secret = await call(ana, "GET", `/applications/shop/clients/${shopWorker}/secret`);
    expect(secret.status).toBe(200);
    expect(secret.body).toMatchObject({
      clientId: shopWorker,
      clientSecret: fakeClient(shopWorker)?.client_secret,
      tokenUrl: `https://${LOGIN}/oauth/token`,
      audience: "api://shop",
    });
    expect(
      (await call(ana, "POST", "/applications/shop/clients", { name: "shop-worker", type: "machine" })).status,
    ).toBe(400);

    // The older service-account routes see the same client.
    const legacy = await call(ana, "GET", "/applications/shop/service-accounts");
    expect(legacy.body).toMatchObject([{ clientId: shopWorker, name: "shop-worker", permissions: ["access"] }]);
  });

  it("changes and removes what a client may do as itself", async () => {
    const path = `/applications/shop/clients/${shopWorker}/permissions`;
    expect((await call(ana, "POST", "/applications/shop/permissions", { value: "orders:read" })).status).toBe(201);
    expect((await call(ana, "PUT", path, { permissions: ["orders:read"] })).status).toBe(200);
    expect(grantsOf(shopWorker, "api://shop")).toEqual([{ subject: "client", scope: ["orders:read"] }]);
    expect((await call(ana, "PUT", path, { permissions: [] })).status).toBe(200);
    expect(grantsOf(shopWorker, "api://shop")).toEqual([]);
    expect((await call(ana, "PUT", path, { permissions: ["orders:read"] })).status).toBe(200);
  });

  it("lets a client ask another application for a role, as itself, only with a secret", async () => {
    expect((await call(ben, "POST", "/applications/billing/permissions", { value: "invoices:read" })).status).toBe(201);
    const role = await call(ben, "POST", "/applications/billing/roles", {
      name: "Billing Reader",
      permissions: [{ app: "billing", value: "invoices:read" }],
    });
    expect(role.status).toBe(201);
    reader = role.body.id;
    const ask = (clientId: string, kind = "application") =>
      call(ana, "POST", "/requests", { kind, app: "shop", clientId, roleId: reader, reason: "Export invoices" });

    // Not requestable until the owner says so.
    expect((await ask(shopWorker)).status).toBe(404);
    expect(
      (await call(ben, "PATCH", `/applications/billing/roles/${reader}`, { requestable: true })).status,
    ).toBeLessThan(300);

    const publicAsks = await ask(shopSpa);
    expect(publicAsks.status).toBe(400);
    expect(publicAsks.body.error).toMatch(/no secret/);
    // A client of an application you do not manage, and a client that is not that application's.
    expect(
      (
        await call(cy, "POST", "/requests", {
          kind: "application",
          app: "shop",
          clientId: shopWorker,
          roleId: reader,
          reason: "x",
        })
      ).status,
    ).toBe(403);
    expect((await ask(billingWeb)).status).toBe(404);

    const asked = await ask(shopWorker);
    expect(asked.status).toBe(201);
    expect((await ask(shopWorker)).status).toBe(400);

    // Only the owner of the application being called decides.
    expect((await call(ana, "POST", `/requests/${asked.body.id}/approve`, {})).status).toBe(403);
    expect((await call(cy, "POST", `/requests/${asked.body.id}/approve`, {})).status).toBe(403);
    expect(grantsOf(shopWorker, "api://billing")).toEqual([]);
    expect((await call(ben, "POST", `/requests/${asked.body.id}/approve`, { note: "ok" })).status).toBe(200);
    expect(grantsOf(shopWorker, "api://billing")).toEqual([{ subject: "client", scope: ["invoices:read"] }]);
    expect((await call(ben, "POST", `/requests/${asked.body.id}/approve`, {})).status).toBe(400);
  });

  it("shows that access on both applications' pages", async () => {
    const from = await call(ben, "GET", "/applications/billing/external-access");
    expect(from.body).toMatchObject([
      { clientId: shopWorker, name: "shop-worker", app: "shop", kind: "application", permissions: ["invoices:read"] },
    ]);
    const to = await call(ana, "GET", "/applications/shop/api-access");
    expect(to.body.access).toMatchObject([
      {
        clientId: shopWorker,
        client: "shop-worker",
        app: "billing",
        kind: "application",
        permissions: ["invoices:read"],
      },
    ]);
  });

  it("has nothing to ask for signed-in users until the setting demands approval", async () => {
    const early = await call(ana, "POST", "/requests", {
      kind: "delegated",
      app: "shop",
      clientId: shopSpa,
      roleId: reader,
      reason: "Show invoices",
    });
    expect(early.status).toBe(400);
    expect(early.body.error).toMatch(/Nothing to ask for/);
    expect(policyOf("api://shop")).toBeUndefined();
  });

  it("turning the setting on gives every sign-in client its own grant, then demands grants", async () => {
    expect((await call(ana, "PUT", "/settings", { requireApiGrants: true })).status).toBe(403);
    expect((await call(admin, "PUT", "/settings", { requireApiGrants: true })).status).toBe(200);
    expect(policyOf("api://shop")).toBe("require_client_grant");
    expect(policyOf("api://billing")).toBe("require_client_grant");
    // The portal's own API is left alone.
    expect(policyOf("api://iam-portal")).toBeUndefined();
    expect(grantsOf(shopSpa, "api://shop")).toEqual([{ subject: "user", scope: ["access", "orders:read"] }]);
    expect(grantsOf(billingWeb, "api://billing")).toEqual([{ subject: "user", scope: ["access", "invoices:read"] }]);
    // A machine client signs nobody in: it gets no user grant, and keeps what it had.
    expect(grantsOf(shopWorker, "api://shop")).toEqual([{ subject: "client", scope: ["orders:read"] }]);
  });

  it("keeps an application's own grants whole as its permissions and clients change", async () => {
    expect((await call(ben, "POST", "/applications/billing/permissions", { value: "invoices:write" })).status).toBe(
      201,
    );
    expect(grantsOf(billingWeb, "api://billing")).toEqual([
      { subject: "user", scope: ["access", "invoices:read", "invoices:write"] },
    ]);
    const mobile = await call(ana, "POST", "/applications/shop/clients", { name: "Shop mobile", type: "native" });
    expect(mobile.status).toBe(201);
    expect(grantsOf(mobile.body.clientId, "api://shop")).toEqual([
      { subject: "user", scope: ["access", "orders:read"] },
    ]);
    expect((await call(ana, "DELETE", `/applications/shop/clients/${mobile.body.clientId}`)).status).toBe(204);
    expect(fakeClient(mobile.body.clientId)).toBeUndefined();
  });

  it("lets a sign-in client ask to act for its users, and a machine client not", async () => {
    const ask = (clientId: string) =>
      call(ana, "POST", "/requests", {
        kind: "delegated",
        app: "shop",
        clientId,
        roleId: reader,
        reason: "Show invoices",
      });
    const machine = await ask(shopWorker);
    expect(machine.status).toBe(400);
    expect(machine.body.error).toMatch(/signs nobody in/);

    const asked = await ask(shopSpa);
    expect(asked.status).toBe(201);
    expect((await call(ben, "POST", `/requests/${asked.body.id}/approve`, {})).status).toBe(200);
    expect(grantsOf(shopSpa, "api://billing")).toEqual([{ subject: "user", scope: ["invoices:read"] }]);
    // The public client was not made able to call as itself along the way.
    expect(fakeClient(shopSpa)?.grant_types).toEqual(["authorization_code", "refresh_token"]);

    const from = await call(ben, "GET", "/applications/billing/external-access");
    expect(from.body.map((e: { kind: string }) => e.kind).sort()).toEqual(["application", "delegated"]);
  });

  it("removes one kind of access and leaves the other", async () => {
    const path = `/applications/billing/external-access/${shopSpa}`;
    expect((await call(ana, "DELETE", `${path}?kind=delegated`)).status).toBe(403);
    expect((await call(ben, "DELETE", path)).status).toBe(404);
    expect((await call(ben, "DELETE", `${path}?kind=delegated`)).status).toBe(204);
    expect(grantsOf(shopSpa, "api://billing")).toEqual([]);
    expect(grantsOf(shopWorker, "api://billing")).toEqual([{ subject: "client", scope: ["invoices:read"] }]);
    // An application's own grant is not "access from another application".
    expect(
      (await call(ben, "DELETE", `/applications/billing/external-access/${billingWeb}?kind=delegated`)).status,
    ).toBe(404);
  });

  it("puts the setting back when Auth0 refuses the change", async () => {
    auth0.refusePolicies = true;
    const off = await call(admin, "PUT", "/settings", { requireApiGrants: false });
    expect(off.status).toBe(502);
    expect(off.body.error).toMatch(/still on/);
    expect((await call(admin, "GET", "/settings")).body.requireApiGrants).toBe(true);
    expect(policyOf("api://shop")).toBe("require_client_grant");
    auth0.refusePolicies = false;
  });

  it("lets a web client call as itself only once it has something to ask for, and blocks making it public then", async () => {
    const path = `/applications/billing/clients/${billingWeb}`;
    expect(fakeClient(billingWeb)?.grant_types).toEqual(["authorization_code", "refresh_token"]);
    expect((await call(ben, "PUT", `${path}/permissions`, { permissions: ["invoices:read"] })).status).toBe(200);
    expect(fakeClient(billingWeb)?.grant_types).toContain("client_credentials");
    expect(grantsOf(billingWeb, "api://billing")).toContainEqual({ subject: "client", scope: ["invoices:read"] });

    const toPublic = await call(ben, "PATCH", path, { type: "spa" });
    expect(toPublic.status).toBe(400);
    expect(toPublic.body.error).toMatch(/as itself/);
    expect((await call(ben, "PATCH", path, { type: "machine" })).status).toBe(400);

    expect((await call(ben, "PUT", `${path}/permissions`, { permissions: [] })).status).toBe(200);
    const now = await call(ben, "PATCH", path, { type: "spa", callbacks: ["https://billing.acme.test/cb"] });
    expect(now.status).toBe(200);
    expect(now.body.type).toBe("spa");
    expect(fakeClient(billingWeb)).toMatchObject({
      app_type: "spa",
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      web_origins: ["https://billing.acme.test"],
      // The launch URL entry that marks it as the main sign-in client survives the edit.
      client_metadata: { app_identifier: "billing", launch_url: "" },
    });
  });

  it("replaces a secret, and only for a client of that application", async () => {
    const before = fakeClient(shopWorker)?.client_secret;
    expect((await call(ben, "POST", `/applications/billing/clients/${shopWorker}/rotate-secret`)).status).toBe(404);
    const rotated = await call(ana, "POST", `/applications/shop/clients/${shopWorker}/rotate-secret`);
    expect(rotated.status).toBe(200);
    expect(rotated.body.clientSecret).not.toBe(before);
  });

  it("gives the portal's own application machine clients only, with no more than their maker holds", async () => {
    expect(
      (await call(admin, "POST", "/applications/iam-portal/clients", { name: "portal-web", type: "web" })).status,
    ).toBe(400);
    const reader: Who = { ...cy, permissions: ["applications:write", "roles:assign", "users:read"] };
    const tooMuch = await call(reader, "POST", "/applications/iam-portal/clients", {
      name: "ci",
      type: "machine",
      permissions: ["users:read", "settings:write"],
    });
    expect(tooMuch.status).toBe(403);
    expect(auth0.clients.some((c) => c.name === "ci")).toBe(false);
    const fine = await call(reader, "POST", "/applications/iam-portal/clients", {
      name: "ci",
      type: "machine",
      permissions: ["users:read"],
    });
    expect(fine.status).toBe(201);
    expect(grantsOf(fine.body.clientId, "api://iam-portal")).toEqual([{ subject: "client", scope: ["users:read"] }]);
  });

  it("deletes every client with its application", async () => {
    expect((await call(ana, "DELETE", "/applications/shop")).status).toBe(403);
    expect((await call(admin, "DELETE", "/applications/shop")).status).toBeLessThan(300);
    expect(fakeClient(shopSpa)).toBeUndefined();
    expect(fakeClient(shopWorker)).toBeUndefined();
    expect(auth0.grants.some((g) => g.client_id === shopWorker || g.audience === "api://shop")).toBe(false);
    expect(fakeClient(billingWeb)).toBeDefined();
  });

  it("asked the stand-in for nothing it does not answer", () => {
    expect(auth0.unknown).toEqual([]);
  });
});
