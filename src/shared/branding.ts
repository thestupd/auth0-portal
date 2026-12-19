/**
 * What the portal calls itself and the organization running it. Set through the environment
 * (.env locally, repo variables in CI: see .env.example) and baked in at build time by
 * vite.config.ts as `__BRANDING__`, so the app, the Worker and the public pages all agree.
 */
export type Branding = {
  /** Shown in the sidebar, the tab title, the MCP consent page and Auth0 client names. */
  appName: string;
  /** The app's logo and favicon: a path on the portal or an absolute URL. */
  logoUrl: string;
  /** Who runs this deployment. Empty: no About, Privacy and Terms pages. */
  orgName: string;
  /** What people call the sign-in service on the public pages, e.g. "Acme SSO". */
  ssoName: string;
  /** Contact address on the public pages. */
  supportEmail: string;
  /** "Last updated" date on the Privacy and Terms pages, e.g. "16 December 2026". Empty: not shown. */
  legalUpdated: string;
  /** Auth0 login page logo. Empty: the portal's own /logo.svg. */
  loginLogoUrl: string;
  /** Auth0 tenant branding logo. Empty: the login logo. */
  tenantLogoUrl: string;
};

export const DEFAULT_APP_NAME = "IAM Portal";

/** Fills in defaults for values left empty. */
export function brandingFrom(env: Record<string, string | undefined>): Branding {
  const v = (name: string) => env[name]?.trim() ?? "";
  const orgName = v("ORG_NAME");
  return {
    appName: v("APP_NAME") || DEFAULT_APP_NAME,
    logoUrl: v("APP_LOGO_URL") || "/logo.svg",
    orgName,
    ssoName: v("SSO_NAME") || (orgName ? `${orgName} SSO` : ""),
    supportEmail: v("SUPPORT_EMAIL"),
    legalUpdated: v("LEGAL_UPDATED"),
    loginLogoUrl: v("LOGIN_LOGO_URL"),
    tenantLogoUrl: v("TENANT_LOGO_URL"),
  };
}

declare const __BRANDING__: Branding | undefined;

/** This build's branding. Outside a Vite build (unit tests) the defaults. */
export const BRANDING: Branding = typeof __BRANDING__ !== "undefined" ? __BRANDING__ : brandingFrom({});
