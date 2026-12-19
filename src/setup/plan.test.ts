import { describe, expect, it } from "vitest";
import { claimNamespaceProblem } from "./auth0-setup";
import { cleanDomain, effectiveSettings, migrationPlan, sameSecret, setupGaps } from "./plan";

describe("migrationPlan", () => {
  const files = [
    { name: "0001_b.sql", sql: "CREATE TABLE b (x);\n--> statement-breakpoint\nCREATE INDEX bi ON b (x);" },
    { name: "0000_a.sql", sql: "CREATE TABLE a (x);" },
    { name: "0002_c.sql", sql: "  \n" },
  ];
  it("skips applied files and keeps file-name order", () => {
    expect(migrationPlan(files, ["0000_a.sql"]).map((m) => m.name)).toEqual(["0001_b.sql", "0002_c.sql"]);
  });
  it("splits Drizzle's statement breakpoints and drops empty statements", () => {
    const [b, c] = migrationPlan(files, ["0000_a.sql"]);
    expect(b.statements).toEqual(["CREATE TABLE b (x);", "CREATE INDEX bi ON b (x);"]);
    expect(c.statements).toEqual([]);
  });
});

describe("effectiveSettings", () => {
  it("prefers environment values, then stored ones", () => {
    const s = effectiveSettings(
      { AUTH0_DOMAIN: "env.auth0.com", AUTH0_SPA_CLIENT_ID: " " },
      {
        AUTH0_DOMAIN: "db.auth0.com",
        AUTH0_SPA_CLIENT_ID: "spa",
      },
    );
    expect(s.AUTH0_DOMAIN).toBe("env.auth0.com");
    expect(s.AUTH0_SPA_CLIENT_ID).toBe("spa");
  });
  it("signs in on the tenant domain without a custom one", () => {
    expect(effectiveSettings({}, { AUTH0_DOMAIN: "t.auth0.com" }).AUTH0_LOGIN_DOMAIN).toBe("t.auth0.com");
    expect(
      effectiveSettings({}, { AUTH0_DOMAIN: "t.auth0.com", AUTH0_LOGIN_DOMAIN: "login.acme.com" }).AUTH0_LOGIN_DOMAIN,
    ).toBe("login.acme.com");
  });
});

describe("setupGaps", () => {
  const done = effectiveSettings({}, { AUTH0_DOMAIN: "t.auth0.com", AUTH0_SPA_CLIENT_ID: "spa" });
  it("asks for the Worker secrets first", () => {
    expect(setupGaps({}, effectiveSettings({}, {}))).toEqual(["secrets", "auth0"]);
  });
  it("is empty once secrets and the Auth0 setup are there", () => {
    expect(setupGaps({ AUTH0_MGMT_CLIENT_ID: "id", AUTH0_MGMT_CLIENT_SECRET: "s" }, done)).toEqual([]);
  });
});

describe("cleanDomain", () => {
  it("accepts what people paste", () => {
    expect(cleanDomain(" https://Acme.us.auth0.com/ ")).toBe("acme.us.auth0.com");
    expect(cleanDomain("login.acme.com.")).toBe("login.acme.com");
  });
  it("rejects what is not a domain", () => {
    for (const v of ["", "localhost", "acme auth0.com", "-a.com"]) expect(cleanDomain(v)).toBeNull();
  });
});

describe("sameSecret", () => {
  it("compares exactly", () => {
    expect(sameSecret("abc", "abc")).toBe(true);
    expect(sameSecret("abc", "abd")).toBe(false);
    expect(sameSecret("abc", "abcd")).toBe(false);
    expect(sameSecret("", "")).toBe(true);
  });
});

describe("claimNamespaceProblem", () => {
  it("wants a prefix ending in / that is not on Auth0", () => {
    expect(claimNamespaceProblem("https://acme.com/")).toBeNull();
    expect(claimNamespaceProblem("authority/")).toBeNull();
    expect(claimNamespaceProblem("https://acme.com")).not.toBeNull();
    expect(claimNamespaceProblem("https://acme.auth0.com/")).not.toBeNull();
  });
});
