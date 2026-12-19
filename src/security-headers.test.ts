import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { htmlPolicy, secured } from "./security-headers";

const hash = (s: string) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;

describe("htmlPolicy", () => {
  it("allows the page's own inline scripts by hash and nothing else inline", async () => {
    const html = `<html><script>window.a=1</script><script type="module" src="/assets/x.js"></script><script></script></html>`;
    const csp = await htmlPolicy(html, "login.example.com");
    expect(csp).toContain(`script-src 'self' ${hash("window.a=1")} ${hash("")}`);
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
  });
  it("lets the app talk to the Auth0 sign-in domain only", async () => {
    const csp = await htmlPolicy("<p></p>", "login.example.com");
    expect(csp).toContain("connect-src 'self' https://login.example.com");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(await htmlPolicy("<p></p>", "")).toContain("connect-src 'self';");
  });
});

describe("secured", () => {
  it("adds headers to HTML, keeping the body and status", async () => {
    const res = await secured(
      new Response("<script>x()</script>", { status: 201, headers: { "content-type": "text/html" } }),
      { loginDomain: "a.example.com", https: true },
    );
    expect(res.status).toBe(201);
    expect(await res.text()).toBe("<script>x()</script>");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("strict-transport-security")).toContain("max-age");
    expect(res.headers.get("content-security-policy")).toContain(hash("x()"));
  });
  it("works on immutable responses and keeps headers already set", async () => {
    const res = await secured(Response.redirect("https://x.example.com/", 303), { loginDomain: "", https: false });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://x.example.com/");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(res.headers.has("strict-transport-security")).toBe(false);
    const own = await secured(new Response("{}", { headers: { "x-frame-options": "SAMEORIGIN" } }), {
      loginDomain: "",
      https: false,
    });
    expect(own.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  });
  it("leaves out the CSP in development", async () => {
    const res = await secured(new Response("<p></p>", { headers: { "content-type": "text/html" } }), {
      loginDomain: "",
      https: false,
      dev: true,
    });
    expect(res.headers.has("content-security-policy")).toBe(false);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });
});
