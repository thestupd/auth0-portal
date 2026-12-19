import { describe, expect, it } from "vitest";
import { brandingFrom } from "../shared/branding";
import { renderLegal } from "./pages";

const ctx = (env: Record<string, string>) => ({
  branding: brandingFrom(env),
  portalHost: "iam.example.com",
  loginHost: "sso.example.com",
});

describe("brandingFrom", () => {
  it("defaults to IAM Portal with the bundled logo and no public pages", () => {
    expect(brandingFrom({})).toEqual({
      appName: "IAM Portal",
      logoUrl: "/logo.svg",
      orgName: "",
      ssoName: "",
      supportEmail: "",
      legalUpdated: "",
      loginLogoUrl: "",
      tenantLogoUrl: "",
    });
  });
  it("derives the SSO name from the organization and trims values", () => {
    const b = brandingFrom({ ORG_NAME: " Acme ", APP_NAME: "Acme Access ", SSO_NAME: "" });
    expect(b).toMatchObject({ appName: "Acme Access", orgName: "Acme", ssoName: "Acme SSO" });
  });
});

describe("renderLegal", () => {
  it("serves nothing without an organization", () => {
    expect(renderLegal("/about", ctx({}))).toBeNull();
  });
  it("fills in the organization, hosts and contact", () => {
    const html = renderLegal("/privacy", ctx({ ORG_NAME: "Acme", SUPPORT_EMAIL: "it@acme.test" })) ?? "";
    expect(html).toContain("<title>Privacy policy · Acme SSO</title>");
    expect(html).toContain("<code>sso.example.com</code>");
    expect(html).toContain('href="mailto:it@acme.test"');
    expect(html).not.toContain("Last updated");
  });
  it("escapes configured values", () => {
    const html = renderLegal("/terms", ctx({ ORG_NAME: "<b>A&B</b>", LEGAL_UPDATED: "1 May 2027" })) ?? "";
    expect(html).toContain("&lt;b&gt;A&amp;B&lt;/b&gt;");
    expect(html).not.toContain("<b>A&B</b>");
    expect(html).toContain("Last updated 1 May 2027");
  });
});
