/**
 * What the portal calls itself and the organization running it. Changed on the portal's Settings
 * page (stored in the database). A value left empty there falls back to this build's default,
 * which comes from the environment (.env locally, repo variables in CI: see .env.example), baked
 * in by vite.config.ts as `__BRANDING__`.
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

/** This build's defaults. Outside a Vite build (unit tests) the plain defaults. */
export const BRANDING: Branding = typeof __BRANDING__ !== "undefined" ? __BRANDING__ : brandingFrom({});

/** Rows of the settings table the Settings page keeps these in (the environment variable names). */
export const BRANDING_KEYS: Record<keyof Branding, string> = {
  appName: "APP_NAME",
  logoUrl: "APP_LOGO_URL",
  orgName: "ORG_NAME",
  ssoName: "SSO_NAME",
  supportEmail: "SUPPORT_EMAIL",
  legalUpdated: "LEGAL_UPDATED",
  loginLogoUrl: "LOGIN_LOGO_URL",
  tenantLogoUrl: "TENANT_LOGO_URL",
};
const FIELDS = Object.keys(BRANDING_KEYS) as (keyof Branding)[];

/** What the Settings page stored: "" for a value left to the default. */
export type StoredBranding = Record<keyof Branding, string>;

export function storedBrandingFrom(rows: Record<string, string | undefined>): StoredBranding {
  const out = {} as StoredBranding;
  for (const f of FIELDS) out[f] = rows[BRANDING_KEYS[f]]?.trim() ?? "";
  return out;
}

/** The branding in effect: a stored value wins, an empty one is `base` (the build's default). */
export function brandingWith(base: Branding, stored: Partial<StoredBranding>): Branding {
  const out = { ...base };
  for (const f of FIELDS) if (stored[f]) out[f] = stored[f];
  // The sign-in service is named after the organization unless it has a name of its own.
  if (stored.orgName && !stored.ssoName) out.ssoName = `${stored.orgName} SSO`;
  return out;
}

const LIMITS: Record<keyof Branding, number> = {
  appName: 60,
  logoUrl: 500,
  orgName: 80,
  ssoName: 80,
  supportEmail: 254,
  legalUpdated: 40,
  loginLogoUrl: 500,
  tenantLogoUrl: 500,
};
const HTTPS_URL = /^https:\/\/[^\s/]+\S*$/;
const PORTAL_PATH = /^\/(?!\/)\S*$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this rejects
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * A change to the branding from the API: only known fields, each a string ("" clears it back to
 * the default). Logos are https URLs; the app's own logo may also be a path on the portal. Throws
 * a message.
 */
export function parseBranding(body: unknown): Partial<StoredBranding> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("branding must be an object");
  const out: Partial<StoredBranding> = {};
  for (const f of FIELDS) {
    const raw = (body as Record<string, unknown>)[f];
    if (raw === undefined) continue;
    if (typeof raw !== "string") throw new Error(`${f} must be text`);
    const v = raw.trim();
    if (v.length > LIMITS[f]) throw new Error(`${f} is too long (at most ${LIMITS[f]} characters)`);
    if (CONTROL.test(v)) throw new Error(`${f} has characters that cannot be used`);
    if (v && f === "logoUrl" && !HTTPS_URL.test(v) && !PORTAL_PATH.test(v))
      throw new Error("logoUrl must be an https:// URL or a path on the portal such as /logo.svg");
    if (v && (f === "loginLogoUrl" || f === "tenantLogoUrl") && !HTTPS_URL.test(v))
      throw new Error(`${f} must be an https:// URL`);
    if (v && f === "supportEmail" && !EMAIL.test(v)) throw new Error("supportEmail must be an email address");
    out[f] = v;
  }
  return out;
}

let live: Branding = BRANDING;

/**
 * The branding in effect in the Worker: this build's defaults with what the Settings page stored.
 * Kept current by src/setup/runtime.ts before each request. (The browser uses src/lib/branding.ts.)
 */
export const branding = (): Branding => live;
export const applyStoredBranding = (rows: Record<string, string | undefined>) => {
  live = brandingWith(BRANDING, storedBrandingFrom(rows));
};
