import { describe, expect, it } from "vitest";
import {
  diffRoles,
  isActive,
  laterExpiry,
  linkProblem,
  ownerChangeProblem,
  ownerRoleProblem,
  parseExpiry,
  pickPrimary,
  planChanges,
  planFrom,
  roleAppProblem,
  roleAudiences,
  sameList,
  serviceClientId,
  splitUserId,
  syncGuard,
  toDbTime,
  tokenPermissions,
  ungrantablePortalPermissions,
  urlProblem,
  withheldPortalPermissions,
} from "./policy";

const now = new Date("2026-12-15T10:00:00Z");

describe("toDbTime", () => {
  it("matches SQLite current_timestamp format", () => {
    expect(toDbTime(now)).toBe("2026-12-15 10:00:00");
  });
});

describe("parseExpiry", () => {
  it("treats empty values as no end date", () => {
    for (const v of [null, undefined, ""]) expect(parseExpiry(v, now)).toBeNull();
  });
  it("reads a bare date as the end of that day UTC", () => {
    expect(parseExpiry("2027-01-31", now)).toBe("2027-01-31 23:59:59");
  });
  it("normalises ISO date-times to UTC", () => {
    expect(parseExpiry("2027-01-31T23:59:59+07:00", now)).toBe("2027-01-31 16:59:59");
  });
  it("rejects past, invalid, far-future and non-string values", () => {
    expect(() => parseExpiry("2026-12-14", now)).toThrow("future");
    expect(() => parseExpiry(now.toISOString(), now)).toThrow("future");
    expect(() => parseExpiry("next week", now)).toThrow("valid");
    expect(() => parseExpiry("2040-01-01", now)).toThrow("5 years");
    expect(() => parseExpiry(123, now)).toThrow("date");
  });
});

describe("isActive", () => {
  it("is active without an end date or before it", () => {
    expect(isActive(null, now)).toBe(true);
    expect(isActive("2026-12-15 10:00:01", now)).toBe(true);
  });
  it("is inactive at or after the end date", () => {
    expect(isActive("2026-12-15 10:00:00", now)).toBe(false);
    expect(isActive("2026-01-01 00:00:00", now)).toBe(false);
  });
});

describe("diffRoles", () => {
  it("returns sorted additions and removals", () => {
    expect(diffRoles(["c", "a", "b"], ["b", "d"])).toEqual({ add: ["a", "c"], remove: ["d"] });
  });
  it("is empty when the sets match regardless of order or duplicates", () => {
    expect(diffRoles(["a", "b", "a"], ["b", "a"])).toEqual({ add: [], remove: [] });
  });
});

describe("sameList", () => {
  it("ignores order and treats undefined as empty", () => {
    expect(sameList(["b", "a"], ["a", "b"])).toBe(true);
    expect(sameList(undefined, [])).toBe(true);
    expect(sameList(["a"], ["a", "b"])).toBe(false);
  });
});

describe("syncGuard", () => {
  it("allows any sync where nobody loses access", () => {
    expect(syncGuard({ portalGrants: 0, checked: 100, losing: 0 })).toEqual({ ok: true });
  });
  it("refuses removals when the portal database is empty, even when forced", () => {
    const r = syncGuard({ portalGrants: 0, checked: 10, losing: 1, force: true });
    expect(r.ok).toBe(false);
  });
  it("allows a few removals", () => {
    expect(syncGuard({ portalGrants: 20, checked: 10, losing: 3 }).ok).toBe(true);
  });
  it("needs force for mass removals", () => {
    expect(syncGuard({ portalGrants: 50, checked: 40, losing: 11 }).ok).toBe(false);
    expect(syncGuard({ portalGrants: 50, checked: 40, losing: 10 }).ok).toBe(true);
    expect(syncGuard({ portalGrants: 50, checked: 40, losing: 11, force: true }).ok).toBe(true);
  });
});

describe("account linking", () => {
  it("splits user ids at the first bar", () => {
    expect(splitUserId("google-oauth2|123")).toEqual({ provider: "google-oauth2", providerUserId: "123" });
    expect(splitUserId("samlp|corp|a@b.c")).toEqual({ provider: "samlp", providerUserId: "corp|a@b.c" });
    expect(() => splitUserId("nobar")).toThrow();
    expect(() => splitUserId("|x")).toThrow();
  });

  it("keeps the longer of two end dates", () => {
    expect(laterExpiry(null, "2027-01-01 00:00:00")).toBeNull();
    expect(laterExpiry("2027-01-01 00:00:00", null)).toBeNull();
    expect(laterExpiry("2027-01-01 00:00:00", "2027-06-01 00:00:00")).toBe("2027-06-01 00:00:00");
  });

  it("keeps the older account as primary", () => {
    const old = { user_id: "google-oauth2|1", created_at: "2026-01-01T00:00:00Z" };
    const fresh = { user_id: "auth0|2", created_at: "2026-12-01T00:00:00Z" };
    expect(pickPrimary(fresh, old)).toEqual([old, fresh]);
    expect(pickPrimary(old, fresh)).toEqual([old, fresh]);
    const [p] = pickPrimary({ user_id: "b" }, { user_id: "a" });
    expect(p.user_id).toBe("a");
  });

  const a = { user_id: "google-oauth2|1", email: "a@x.com", email_verified: true, identities: [{}] };
  const b = { user_id: "auth0|2", email: "a@X.com", email_verified: true, identities: [{}] };
  it("links two accounts that verified the same email", () => {
    expect(linkProblem(a, b)).toBeNull();
  });
  it("refuses self, different emails and accounts with their own linked methods", () => {
    expect(linkProblem(a, a)).toMatch(/itself/);
    expect(linkProblem(a, { ...b, email: "b@x.com" })).toMatch(/same email/);
    expect(linkProblem(a, { ...b, identities: [{}, {}] })).toMatch(/Unlink/);
    expect(linkProblem({ user_id: "x|1" }, { user_id: "y|2" })).toMatch(/same email/);
  });
  it("refuses when either account has not verified the email", () => {
    expect(linkProblem(a, { ...b, email_verified: false })).toMatch(/verified/);
    expect(linkProblem({ ...a, email_verified: undefined }, b)).toMatch(/verified/);
  });
});

describe("planFrom", () => {
  it("finds nothing to do when Auth0 matches", () => {
    const p = planFrom({
      userId: "u",
      want: { roleIds: ["r1"], groups: ["eng"], apps: ["cf"] },
      have: { roleIds: ["r1"], groups: ["eng"], apps: ["cf"] },
    });
    expect(planChanges(p)).toBe(false);
  });

  it("adds, removes and rewrites metadata, and reports lost apps", () => {
    const p = planFrom({
      userId: "u",
      email: "a@x.com",
      want: { roleIds: ["r2"], groups: [], apps: ["b", "a", "a"] },
      have: { roleIds: ["r1"], groups: ["eng"], apps: ["c"] },
    });
    expect(p).toMatchObject({ add: ["r2"], remove: ["r1"], apps: ["a", "b"], metadataChanged: true, losesApps: ["c"] });
  });

  it("treats missing metadata as empty", () => {
    expect(
      planFrom({ userId: "u", want: { roleIds: [], groups: [], apps: [] }, have: { roleIds: [] } }).metadataChanged,
    ).toBe(false);
  });
});

describe("tokenPermissions", () => {
  it("reads permissions from a user token and ignores its scope", () => {
    expect(tokenPermissions({ permissions: ["users:read"], scope: "openid profile" })).toEqual(["users:read"]);
  });
  it("reads a service account's scope, merged with any permissions claim", () => {
    expect(
      tokenPermissions({ gty: "client-credentials", scope: "users:read groups:read", permissions: ["users:read"] }),
    ).toEqual(["users:read", "groups:read"]);
  });
  it("tolerates missing or malformed claims", () => {
    expect(tokenPermissions({})).toEqual([]);
    expect(tokenPermissions({ permissions: "users:read", gty: "client-credentials", scope: 3 })).toEqual([]);
  });
});

describe("serviceClientId", () => {
  it("is null for user tokens", () => {
    expect(serviceClientId({ sub: "google-oauth2|1", azp: "spa" })).toBeNull();
  });
  it("uses azp, else the sub of a client-credentials token", () => {
    expect(serviceClientId({ gty: "client-credentials", azp: "abc", sub: "abc@clients" })).toBe("abc");
    expect(serviceClientId({ gty: "client-credentials", sub: "abc@clients" })).toBe("abc");
  });
});

describe("withheldPortalPermissions", () => {
  const held = new Set(["users:read", "applications:write"]);
  it("withholds portal permissions the caller lacks", () => {
    expect(withheldPortalPermissions("iam-portal", "iam-portal", ["users:read", "roles:assign"], held)).toEqual([
      "roles:assign",
    ]);
  });
  it("withholds nothing for other applications", () => {
    expect(withheldPortalPermissions("argocd", "iam-portal", ["sync", "admin"], held)).toEqual([]);
  });
});

describe("ungrantablePortalPermissions", () => {
  const portal = "api://iam-portal";
  const all = ["users:read", "roles:assign", "groups:write"];
  const perm = (api: string, name: string) => ({ resource_server_identifier: api, permission_name: name });
  it("lists portal permissions the caller does not hold", () => {
    const granted = [perm(portal, "users:read"), perm(portal, "roles:assign"), perm(portal, "groups:write")];
    expect(ungrantablePortalPermissions(granted, portal, all, new Set(["users:read"]))).toEqual([
      "groups:write",
      "roles:assign",
    ]);
  });
  it("is empty when the caller holds them all (administrators)", () => {
    expect(ungrantablePortalPermissions([perm(portal, "roles:assign")], portal, all, new Set(all))).toEqual([]);
  });
  it("ignores other applications and the portal's access permission", () => {
    const granted = [perm("api://argocd", "admin"), perm("api://argocd", "roles:assign"), perm(portal, "access")];
    expect(ungrantablePortalPermissions(granted, portal, all, new Set())).toEqual([]);
  });
});

describe("ownerChangeProblem", () => {
  it("never lets owners change their own membership", () => {
    expect(ownerChangeProblem({ ownerExpiresAt: null, self: true, expiry: undefined })).toMatch(/own membership/);
  });
  it("lets owners without an end date give any end date", () => {
    expect(ownerChangeProblem({ ownerExpiresAt: null, self: false, expiry: null })).toBeNull();
    expect(ownerChangeProblem({ ownerExpiresAt: null, self: false, expiry: "2030-01-01 00:00:00" })).toBeNull();
  });
  it("keeps access given by an expiring owner within the owner's own end date", () => {
    const owner = { ownerExpiresAt: "2027-01-31 23:59:59", self: false };
    expect(ownerChangeProblem({ ...owner, expiry: "2027-01-31 23:59:59" })).toBeNull();
    expect(ownerChangeProblem({ ...owner, expiry: undefined })).toBeNull();
    expect(ownerChangeProblem({ ...owner, expiry: "2027-02-01 00:00:00" })).toMatch(/not longer/);
    expect(ownerChangeProblem({ ...owner, expiry: null })).toMatch(/not longer/);
  });
});

describe("roles and their application", () => {
  const perm = (api: string, name = "access") => ({ resource_server_identifier: api, permission_name: name });
  const grafana = "api://grafana";
  const argocd = "api://argocd";

  it("finds the application a role belongs to from its permissions", () => {
    expect(roleAudiences([perm(grafana), perm(grafana, "dashboards:edit")])).toEqual([grafana]);
    expect(roleAudiences([perm(grafana), perm(argocd)])).toEqual([argocd, grafana]);
    expect(roleAudiences([])).toEqual([]);
  });

  it("lets an application's owner give that application's roles", () => {
    expect(ownerRoleProblem([grafana], new Set([grafana]))).toBeNull();
    expect(ownerRoleProblem([argocd, grafana], new Set([grafana, argocd]))).toBeNull();
  });
  it("refuses roles of other applications, also when only part of the role is", () => {
    expect(ownerRoleProblem([argocd], new Set([grafana]))).toMatch(/do not own/);
    expect(ownerRoleProblem([argocd, grafana], new Set([grafana]))).toMatch(/api:\/\/argocd/);
    expect(ownerRoleProblem([grafana], new Set())).toMatch(/do not own/);
  });
  it("refuses a role without permissions: it belongs to no application", () => {
    expect(ownerRoleProblem([], new Set([grafana]))).toMatch(/no application/);
  });

  it("keeps a role to one application", () => {
    expect(roleAppProblem([], [grafana])).toBeNull();
    expect(roleAppProblem([grafana], [grafana])).toBeNull();
    expect(roleAppProblem([grafana], [])).toBeNull();
    expect(roleAppProblem([], [])).toBeNull();
    expect(roleAppProblem([], [grafana, argocd])).toMatch(/one application/);
    expect(roleAppProblem([grafana], [argocd])).toMatch(/one application/);
  });
  it("lets a role that already mixes applications grow within them, not beyond", () => {
    expect(roleAppProblem([grafana, argocd], [grafana])).toBeNull();
    expect(roleAppProblem([grafana, argocd], ["api://vault"])).toMatch(/one application/);
  });
});

describe("urlProblem", () => {
  it("accepts https, and http on this machine", () => {
    for (const u of ["https://app.example.com/cb", "http://localhost:3000/cb", "http://127.0.0.1/x"])
      expect(urlProblem(u)).toBeNull();
  });
  it("refuses other schemes, even on localhost", () => {
    for (const u of [
      "javascript://localhost/%0aalert(1)",
      "data://localhost/x",
      "vbscript://localhost/x",
      "http://example.com/cb",
      "ftp://localhost/x",
    ])
      expect(urlProblem(u)).toMatch(/https/);
    expect(urlProblem("not a url")).toMatch(/valid/);
  });
});
