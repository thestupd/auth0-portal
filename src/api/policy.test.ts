import { describe, expect, it } from "vitest";
import {
  activationState,
  clientRequestProblem,
  clientTypeOf,
  clientTypeSettings,
  DEFAULT_PORTAL_SETTINGS,
  decidesByPermission,
  diffRoles,
  grantedScopes,
  grantSubject,
  hasSecret,
  isActive,
  isClientKind,
  isPublicClient,
  issuedToPortal,
  laterExpiry,
  linkProblem,
  ownerChangeProblem,
  parseDomains,
  parseExpiry,
  parsePortalSettings,
  pickPrimary,
  planChanges,
  planFrom,
  portalSettingsFrom,
  projectMonth,
  roleAudiences,
  sameList,
  scopedRoleProblem,
  selfServiceProblem,
  serviceClientId,
  signsIn,
  splitUserId,
  syncGuard,
  toDbTime,
  tokenPermissions,
  ungrantablePortalPermissions,
  urlProblem,
  usageMetric,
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

  it("lists the applications a set of permissions comes from", () => {
    expect(roleAudiences([perm(grafana), perm(grafana, "dashboards:edit")])).toEqual([grafana]);
    expect(roleAudiences([perm(grafana), perm(argocd)])).toEqual([argocd, grafana]);
    expect(roleAudiences([])).toEqual([]);
  });

  it("lets an application role hold its own application's permissions, or none", () => {
    expect(scopedRoleProblem(grafana, [perm(grafana), perm(grafana, "dashboards:edit")])).toBeNull();
    expect(scopedRoleProblem(grafana, [])).toBeNull();
  });
  it("refuses another application's permissions in an application role", () => {
    expect(scopedRoleProblem(grafana, [perm(argocd)])).toMatch(/own application/);
    expect(scopedRoleProblem(grafana, [perm(grafana), perm("api://iam-portal", "roles:assign")])).toMatch(
      /own application/,
    );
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

describe("portal settings", () => {
  it("are all off until stored, with limits that fall back when unreadable", () => {
    expect(portalSettingsFrom({})).toEqual(DEFAULT_PORTAL_SETTINGS);
    expect(DEFAULT_PORTAL_SETTINGS.selfServiceApplications).toBe(false);
    expect(DEFAULT_PORTAL_SETTINGS.selfServiceGroups).toBe(false);
    expect(
      portalSettingsFrom({
        SELF_SERVICE_APPLICATIONS: "true",
        SELF_SERVICE_APPLICATION_LIMIT: "3",
        SELF_SERVICE_GROUPS: "yes",
        SELF_SERVICE_GROUP_LIMIT: "0",
      }),
    ).toEqual({
      selfServiceApplications: true,
      applicationLimit: 3,
      selfServiceGroups: false,
      groupLimit: 10,
      accessRequests: false,
      activationRequired: false,
      autoActivateDomains: [],
      tokenLifetimeDays: 7,
      m2mMonthlyQuota: 1000,
      requireApiGrants: false,
    });
  });

  it("accept only switches as booleans and limits from 1 to 100", () => {
    expect(parsePortalSettings({ selfServiceGroups: true, groupLimit: 2, other: 1 })).toEqual({
      selfServiceGroups: true,
      groupLimit: 2,
    });
    expect(() => parsePortalSettings({ selfServiceApplications: "true" })).toThrow(/true or false/);
    expect(() => parsePortalSettings({ applicationLimit: 0 })).toThrow(/1 to 100/);
    expect(() => parsePortalSettings({ groupLimit: 1.5 })).toThrow(/1 to 100/);
    expect(() => parsePortalSettings({ groupLimit: 101 })).toThrow(/1 to 100/);
  });
});

describe("selfServiceProblem", () => {
  const ok = { what: "applications", enabled: true, service: false, emailVerified: true, owned: 0, limit: 2 } as const;

  it("lets a verified member create up to the limit when it is turned on", () => {
    expect(selfServiceProblem(ok)).toBeNull();
    expect(selfServiceProblem({ ...ok, owned: 1 })).toBeNull();
    expect(selfServiceProblem({ ...ok, owned: 2 })).toMatch(/already own 2 applications/);
  });

  it("refuses when it is off, for service accounts and for unverified emails", () => {
    expect(selfServiceProblem({ ...ok, enabled: false })).toMatch(/turn that on in Settings/);
    expect(selfServiceProblem({ ...ok, service: true })).toMatch(/service account/);
    expect(selfServiceProblem({ ...ok, emailVerified: false })).toMatch(/Verify your email/);
    expect(selfServiceProblem({ ...ok, what: "groups", enabled: false })).toMatch(/create groups themselves/);
  });
});

describe("access requests", () => {
  const has =
    (...held: string[]) =>
    (p: string) =>
      held.includes(p);

  it("are off until turned on, and the switch is a boolean", () => {
    expect(DEFAULT_PORTAL_SETTINGS.accessRequests).toBe(false);
    expect(portalSettingsFrom({ ACCESS_REQUESTS: "true" }).accessRequests).toBe(true);
    expect(parsePortalSettings({ accessRequests: true })).toEqual({ accessRequests: true });
    expect(() => parsePortalSettings({ accessRequests: 1 })).toThrow(/true or false/);
  });

  it("are decided with roles:assign for people and groups", () => {
    expect(decidesByPermission("user", has("roles:assign"))).toBe(true);
    expect(decidesByPermission("group", has("roles:assign"))).toBe(true);
    expect(decidesByPermission("user", has("applications:write", "roles:write"))).toBe(false);
  });

  it("need applications:write as well for a service account", () => {
    expect(decidesByPermission("service", has("roles:assign"))).toBe(false);
    expect(decidesByPermission("service", has("applications:write"))).toBe(false);
    expect(decidesByPermission("service", has("applications:write", "roles:assign"))).toBe(true);
  });

  it("give a service account the role's permissions of that application only, keeping what it has", () => {
    const role = [
      { resource_server_identifier: "api://grafana", permission_name: "dashboards:read" },
      { resource_server_identifier: "api://grafana", permission_name: "access" },
      { resource_server_identifier: "api://iam-portal", permission_name: "users:write" },
    ];
    expect(grantedScopes(["alerts:read", "access"], role, "api://grafana")).toEqual({
      scope: ["alerts:read", "access", "dashboards:read"],
      added: ["dashboards:read"],
    });
    expect(grantedScopes([], role, "api://wiki")).toEqual({ scope: [], added: [] });
  });
});

describe("activation", () => {
  const since = "2026-12-21T00:00:00.000Z";
  const rules = { since, domains: ["fpt.com"] };
  const fresh = { createdAt: "2026-12-22T08:00:00.000Z", email: "new@other.com", emailVerified: true };

  it("is off by default: every account is active, whatever was decided before", () => {
    expect(DEFAULT_PORTAL_SETTINGS.activationRequired).toBe(false);
    expect(activationState(fresh, { since: null, domains: [] })).toBe("active");
    expect(activationState({ ...fresh, activated: false }, { since: null, domains: [] })).toBe("active");
  });

  it("makes an account created after it was turned on wait for approval", () => {
    expect(activationState(fresh, rules)).toBe("pending");
    expect(activationState({ ...fresh, activated: true }, rules)).toBe("active");
    expect(activationState({ email: "x@other.com" }, rules)).toBe("pending");
  });

  it("keeps accounts that existed before it was turned on", () => {
    expect(activationState({ ...fresh, createdAt: "2026-12-20T23:59:59.000Z" }, rules)).toBe("active");
  });

  it("activates a verified email of a listed domain, and only that", () => {
    expect(activationState({ ...fresh, email: "An@FPT.com" }, rules)).toBe("active");
    expect(activationState({ ...fresh, email: "an@fpt.com", emailVerified: false }, rules)).toBe("pending");
    expect(activationState({ ...fresh, email: "an@fpt.com.evil.test" }, rules)).toBe("pending");
    expect(activationState({ ...fresh, email: "an@notfpt.com" }, rules)).toBe("pending");
    expect(activationState({ ...fresh, email: "fpt.com@evil.test" }, rules)).toBe("pending");
  });

  it("lets a deactivation win over the domain and the account's age", () => {
    expect(activationState({ ...fresh, email: "an@fpt.com", activated: false }, rules)).toBe("deactivated");
    expect(activationState({ createdAt: "2020-01-01T00:00:00.000Z", activated: false }, rules)).toBe("deactivated");
  });

  it("reads domains leniently and refuses what is not one", () => {
    expect(parseDomains([" @FPT.com ", "fpt.com", "", "sub.example.org"])).toEqual(["fpt.com", "sub.example.org"]);
    expect(parsePortalSettings({ activationRequired: true, autoActivateDomains: ["fpt.com"] })).toEqual({
      activationRequired: true,
      autoActivateDomains: ["fpt.com"],
    });
    expect(
      portalSettingsFrom({ ACTIVATION_REQUIRED: "true", AUTO_ACTIVATE_DOMAINS: "fpt.com,example.org" }),
    ).toMatchObject({
      activationRequired: true,
      autoActivateDomains: ["fpt.com", "example.org"],
    });
    for (const bad of ["fpt", "a@fpt.com", "*.fpt.com", "fpt.com/x", "fpt .com"])
      expect(() => parseDomains([bad])).toThrow(/not an email domain/);
    expect(() => parseDomains("fpt.com")).toThrow(/list of domains/);
    expect(() => parseDomains(Array.from({ length: 30 }, (_, i) => `domain-number-${i}.example.com`))).toThrow(/255/);
  });
});

describe("machine tokens", () => {
  const domains = ["acme.eu.auth0.com", "login.acme.com"];
  const internal = ["mgmt-client"];

  it("last 7 days and count against 1,000 a month unless the settings say otherwise", () => {
    expect(DEFAULT_PORTAL_SETTINGS.tokenLifetimeDays).toBe(7);
    expect(DEFAULT_PORTAL_SETTINGS.m2mMonthlyQuota).toBe(1000);
    expect(portalSettingsFrom({ TOKEN_LIFETIME_DAYS: "30", M2M_MONTHLY_QUOTA: "5000" })).toMatchObject({
      tokenLifetimeDays: 30,
      m2mMonthlyQuota: 5000,
    });
    expect(portalSettingsFrom({ TOKEN_LIFETIME_DAYS: "31", M2M_MONTHLY_QUOTA: "0" })).toMatchObject({
      tokenLifetimeDays: 7,
      m2mMonthlyQuota: 1000,
    });
    expect(parsePortalSettings({ tokenLifetimeDays: 1, m2mMonthlyQuota: 25000 })).toEqual({
      tokenLifetimeDays: 1,
      m2mMonthlyQuota: 25000,
    });
    expect(() => parsePortalSettings({ tokenLifetimeDays: 31 })).toThrow(/1 to 30/);
    expect(() => parsePortalSettings({ tokenLifetimeDays: 0.5 })).toThrow(/1 to 30/);
    expect(() => parsePortalSettings({ m2mMonthlyQuota: 0 })).toThrow(/whole number/);
  });

  it("count toward the quota when they are for one of the tenant's own APIs", () => {
    expect(usageMetric({ type: "seccft", audience: "api://grafana", client_id: "sa1" }, domains, internal)).toBe("m2m");
    expect(usageMetric({ type: "seccft", client_id: "sa1" }, domains, internal)).toBe("m2m");
  });

  it("do not count when they are for Auth0's own APIs", () => {
    expect(
      usageMetric(
        { type: "seccft", audience: "https://acme.eu.auth0.com/api/v2/", client_id: "sa1" },
        domains,
        internal,
      ),
    ).toBe("m2m_internal");
    expect(usageMetric({ type: "seccft", client_id: "mgmt-client" }, domains, internal)).toBe("m2m_internal");
    // A look-alike host is somebody's own API.
    expect(usageMetric({ type: "seccft", audience: "https://acme.eu.auth0.com.evil.test/" }, domains, internal)).toBe(
      "m2m",
    );
  });

  it("are told apart from sign-ins, failures and sign-ups, and other events are left out", () => {
    expect(usageMetric({ type: "feccft" }, domains, internal)).toBe("m2m_failed");
    expect(usageMetric({ type: "s" }, domains, internal)).toBe("login");
    for (const type of ["f", "fp", "fu"]) expect(usageMetric({ type }, domains, internal)).toBe("login_failed");
    expect(usageMetric({ type: "ss" }, domains, internal)).toBe("signup");
    expect(usageMetric({ type: "slo" }, domains, internal)).toBeNull();
  });

  it("are projected to the end of the month at the rate so far", () => {
    expect(projectMonth(300, new Date("2026-12-11T00:00:00Z"))).toBe(930);
    expect(projectMonth(0, new Date("2026-12-11T00:00:00Z"))).toBe(0);
    expect(projectMonth(28, new Date("2027-02-15T00:00:00Z"))).toBe(56);
    // The first hour of a month does not divide by zero.
    expect(Number.isFinite(projectMonth(5, new Date("2026-12-01T00:00:00Z")))).toBe(true);
  });
});

describe("issuedToPortal", () => {
  const portal = ["spa-client", "mcp-client"];

  it("accepts a token issued to the portal's own app or its MCP client", () => {
    expect(issuedToPortal({ sub: "google-oauth2|1", azp: "spa-client" }, portal)).toBe(true);
    expect(issuedToPortal({ sub: "google-oauth2|1", azp: "mcp-client" }, portal)).toBe(true);
  });

  it("refuses a token another application's sign-in client got for the portal's audience", () => {
    expect(issuedToPortal({ sub: "google-oauth2|1", azp: "someones-app" }, portal)).toBe(false);
  });

  it("refuses a token that names no client, and everything when the portal's clients are unknown", () => {
    expect(issuedToPortal({ sub: "google-oauth2|1" }, portal)).toBe(false);
    expect(issuedToPortal({ sub: "google-oauth2|1", azp: "" }, portal)).toBe(false);
    expect(issuedToPortal({ sub: "google-oauth2|1", azp: ["spa-client"] }, portal)).toBe(false);
    expect(issuedToPortal({ sub: "google-oauth2|1", azp: "spa-client" }, [])).toBe(false);
  });
});

describe("one application calling another", () => {
  const admin = (p: string) => ["applications:write", "roles:assign"].includes(p);
  const assigner = (p: string) => p === "roles:assign";

  it("is a request for a client, decided like any change to what a machine may do", () => {
    for (const kind of ["service", "application", "delegated"] as const) {
      expect(isClientKind(kind)).toBe(true);
      expect(decidesByPermission(kind, admin)).toBe(true);
      expect(decidesByPermission(kind, assigner)).toBe(false);
    }
    for (const kind of ["user", "group"] as const) {
      expect(isClientKind(kind)).toBe(false);
      expect(decidesByPermission(kind, assigner)).toBe(true);
    }
  });

  it("ends in a client grant as itself, or a user grant when it acts for its signed-in users", () => {
    expect(grantSubject("application")).toBe("client");
    expect(grantSubject("service")).toBe("client");
    expect(grantSubject("delegated")).toBe("user");
  });

  it("needs no approval for signed-in users until the setting says so", () => {
    expect(DEFAULT_PORTAL_SETTINGS.requireApiGrants).toBe(false);
    expect(portalSettingsFrom({ REQUIRE_API_GRANTS: "true" }).requireApiGrants).toBe(true);
    expect(parsePortalSettings({ requireApiGrants: true })).toEqual({ requireApiGrants: true });
    expect(() => parsePortalSettings({ requireApiGrants: "yes" })).toThrow(/true or false/);
  });
});

describe("client types", () => {
  it("are read from what Auth0 holds, and a client with a secret is the default", () => {
    expect(clientTypeOf({ app_type: "regular_web", token_endpoint_auth_method: "client_secret_post" })).toBe("web");
    expect(clientTypeOf({})).toBe("web");
    expect(clientTypeOf({ app_type: "spa", token_endpoint_auth_method: "none" })).toBe("spa");
    expect(clientTypeOf({ app_type: "native", token_endpoint_auth_method: "none" })).toBe("native");
    // Made public in the Auth0 dashboard without changing its type: still no secret to call with.
    expect(clientTypeOf({ app_type: "regular_web", token_endpoint_auth_method: "none" })).toBe("spa");
  });

  it("are public when they keep no secret", () => {
    expect(isPublicClient("web")).toBe(false);
    expect(isPublicClient("spa")).toBe(true);
    expect(isPublicClient("native")).toBe(true);
  });

  it("tell Auth0 how the client proves itself, and for a browser app where it runs", () => {
    expect(clientTypeSettings("web", ["https://a.example/cb"])).toEqual({
      app_type: "regular_web",
      token_endpoint_auth_method: "client_secret_post",
    });
    expect(clientTypeSettings("native", ["https://a.example/cb"])).toEqual({
      app_type: "native",
      token_endpoint_auth_method: "none",
    });
    expect(
      clientTypeSettings("spa", [
        "https://a.example/cb",
        "https://a.example/silent",
        "http://localhost:5173/cb",
        "nope",
      ]),
    ).toEqual({
      app_type: "spa",
      token_endpoint_auth_method: "none",
      web_origins: ["http://localhost:5173", "https://a.example"],
    });
  });
});

describe("an application's clients", () => {
  it("include machine clients, which were service accounts", () => {
    expect(clientTypeOf({ app_type: "non_interactive", token_endpoint_auth_method: "client_secret_post" })).toBe(
      "machine",
    );
    expect(clientTypeSettings("machine", [])).toEqual({
      app_type: "non_interactive",
      token_endpoint_auth_method: "client_secret_post",
    });
  });

  it("call as themselves only with a secret, and sign people in unless they are machines", () => {
    expect((["web", "spa", "native", "machine"] as const).filter(hasSecret)).toEqual(["web", "machine"]);
    expect((["web", "spa", "native", "machine"] as const).filter(signsIn)).toEqual(["web", "spa", "native"]);
    expect(isPublicClient("machine")).toBe(false);
  });

  it("can be asked for as themselves only with a secret", () => {
    for (const kind of ["application", "service"] as const) {
      expect(clientRequestProblem(kind, "web")).toBeNull();
      expect(clientRequestProblem(kind, "machine")).toBeNull();
      expect(clientRequestProblem(kind, "spa")).toMatch(/no secret/);
      expect(clientRequestProblem(kind, "native")).toMatch(/no secret/);
    }
  });

  it("can be asked to act for signed-in users only when people sign in through them", () => {
    for (const type of ["web", "spa", "native"] as const) expect(clientRequestProblem("delegated", type)).toBeNull();
    expect(clientRequestProblem("delegated", "machine")).toMatch(/signs nobody in/);
  });

  it("are never the subject of a request for a person or a group", () => {
    expect(clientRequestProblem("user", "web")).not.toBeNull();
    expect(clientRequestProblem("group", "machine")).not.toBeNull();
  });
});
