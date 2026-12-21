import { describe, expect, it } from "vitest";
import { brandingFrom, brandingWith, parseBranding, storedBrandingFrom } from "./branding";

const base = brandingFrom({ APP_NAME: "Built Name", ORG_NAME: "Built Org", SUPPORT_EMAIL: "it@built.test" });

describe("brandingWith", () => {
  it("is the build's default where nothing is stored", () => {
    expect(brandingWith(base, storedBrandingFrom({}))).toEqual(base);
    expect(brandingWith(base, storedBrandingFrom({ APP_NAME: "  " }))).toEqual(base);
  });

  it("lets a stored value win over the build's default", () => {
    const b = brandingWith(
      base,
      storedBrandingFrom({ APP_NAME: " Acme Access ", APP_LOGO_URL: "https://acme.test/l.svg" }),
    );
    expect(b.appName).toBe("Acme Access");
    expect(b.logoUrl).toBe("https://acme.test/l.svg");
    expect(b.supportEmail).toBe("it@built.test");
  });

  it("names the sign-in service after a stored organization unless it has its own name", () => {
    expect(brandingWith(base, storedBrandingFrom({ ORG_NAME: "Acme" })).ssoName).toBe("Acme SSO");
    expect(brandingWith(base, storedBrandingFrom({ ORG_NAME: "Acme", SSO_NAME: "Acme ID" })).ssoName).toBe("Acme ID");
    expect(brandingWith(base, storedBrandingFrom({})).ssoName).toBe("Built Org SSO");
  });
});

describe("parseBranding", () => {
  it("keeps known text fields, trimmed, and an empty value to clear one", () => {
    expect(parseBranding({ appName: " Acme ", orgName: "", unknown: "x" })).toEqual({ appName: "Acme", orgName: "" });
  });

  it("takes https logos, and a path on the portal for the site's own logo only", () => {
    expect(parseBranding({ logoUrl: "/brand/logo.svg", loginLogoUrl: "https://cdn.acme.test/l.png" })).toEqual({
      logoUrl: "/brand/logo.svg",
      loginLogoUrl: "https://cdn.acme.test/l.png",
    });
    for (const logoUrl of [
      "javascript:alert(1)",
      "http://acme.test/l.png",
      "//evil.test/l.png",
      "data:image/png;base64,AA",
    ])
      expect(() => parseBranding({ logoUrl })).toThrow(/https/);
    expect(() => parseBranding({ loginLogoUrl: "/logo.svg" })).toThrow(/https/);
    expect(() => parseBranding({ tenantLogoUrl: "http://acme.test/l.png" })).toThrow(/https/);
  });

  it("refuses values that are not text, too long, not an email, or hold control characters", () => {
    expect(() => parseBranding("Acme")).toThrow(/object/);
    expect(() => parseBranding({ appName: 5 })).toThrow(/must be text/);
    expect(() => parseBranding({ appName: "x".repeat(61) })).toThrow(/too long/);
    expect(() => parseBranding({ supportEmail: "not an address" })).toThrow(/email/);
    expect(() => parseBranding({ orgName: "Acme\u0007" })).toThrow(/cannot be used/);
  });
});
