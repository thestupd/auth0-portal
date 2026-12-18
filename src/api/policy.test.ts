import { describe, expect, it } from "vitest";
import {
  diffRoles,
  isActive,
  laterExpiry,
  linkProblem,
  parseExpiry,
  pickPrimary,
  planChanges,
  planFrom,
  sameList,
  serviceClientId,
  splitUserId,
  syncGuard,
  toDbTime,
  tokenPermissions,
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

  it("only links distinct accounts with the same email", () => {
    const a = { user_id: "google-oauth2|1", email: "A@x.com", identities: [{}] };
    expect(linkProblem(a, a)).toMatch(/itself/);
    expect(linkProblem(a, { user_id: "auth0|2", email: "b@x.com" })).toMatch(/same email/);
    expect(linkProblem(a, { user_id: "auth0|2", email: "a@x.com", identities: [{}, {}] })).toMatch(/Unlink/);
    expect(linkProblem(a, { user_id: "auth0|2", email: "a@X.com", identities: [{}] })).toBeNull();
    expect(linkProblem({ user_id: "x|1" }, { user_id: "y|2" })).toMatch(/same email/);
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
