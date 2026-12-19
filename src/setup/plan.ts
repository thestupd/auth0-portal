/**
 * Pure helpers for the first-run setup, kept free of I/O and bindings so they can be unit tested
 * (src/setup/plan.test.ts).
 */

/** Migrations not applied yet, in file-name order, each split into its statements. */
export function migrationPlan(files: { name: string; sql: string }[], applied: string[]) {
  const done = new Set(applied);
  return [...files]
    .sort((a, b) => a.name.localeCompare(b.name))
    .filter((f) => !done.has(f.name))
    .map((f) => ({
      name: f.name,
      // Drizzle separates statements with this marker; a file without it is one statement.
      statements: f.sql
        .split("--> statement-breakpoint")
        .map((s) => s.trim())
        .filter(Boolean),
    }));
}

/** Settings the setup page can store (the environment variables they stand in for). */
export const SETTING_KEYS = [
  "AUTH0_DOMAIN",
  "AUTH0_LOGIN_DOMAIN",
  "AUTH0_SPA_CLIENT_ID",
  "AUTH0_MCP_CLIENT_ID",
  "BOOTSTRAP_ADMIN_EMAIL",
  "CLAIM_NAMESPACE",
  "PORTAL_URL",
  "SETUP_VERSION",
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

/**
 * The settings in effect: an environment variable with a value wins over the stored setting, so a
 * deployment configured through the environment (CI variables, .env) is never changed by the database.
 * AUTH0_LOGIN_DOMAIN falls back to AUTH0_DOMAIN.
 */
export function effectiveSettings(
  env: Record<string, unknown>,
  stored: Partial<Record<SettingKey, string>>,
): Record<SettingKey, string> {
  const out = {} as Record<SettingKey, string>;
  for (const key of SETTING_KEYS) {
    const fromEnv = typeof env[key] === "string" ? (env[key] as string).trim() : "";
    out[key] = fromEnv || stored[key]?.trim() || "";
  }
  out.AUTH0_LOGIN_DOMAIN ||= out.AUTH0_DOMAIN;
  return out;
}

/** What still keeps the portal from working; empty when it is set up. */
export function setupGaps(env: Record<string, unknown>, s: Record<SettingKey, string>): ("secrets" | "auth0")[] {
  const gaps: ("secrets" | "auth0")[] = [];
  if (!env.AUTH0_MGMT_CLIENT_ID || !env.AUTH0_MGMT_CLIENT_SECRET) gaps.push("secrets");
  if (!s.AUTH0_DOMAIN || !s.AUTH0_SPA_CLIENT_ID) gaps.push("auth0");
  return gaps;
}

/** A bare Auth0 domain from what someone typed: no scheme, path or trailing dot. Null if it is not one. */
export function cleanDomain(input: string): string | null {
  const d = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/\.$/, "");
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d) ? d : null;
}

/** Compares two strings in time that does not depend on where they differ. */
export function sameSecret(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}
