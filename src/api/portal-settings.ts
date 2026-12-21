/**
 * The portal's own settings, changed on its Settings page by people with settings:write. They say
 * what members may do themselves, without any portal permission:
 *
 *   register an application   they become its owner and manage it (src/api/grants.ts)
 *   create a group            they become its owner, and may rename and delete it
 *
 * Both are off until turned on, and each member is limited in how many they may own. The rules are
 * in policy.ts (selfServiceProblem); the values live in the settings table.
 *
 * The page also holds the site's name and branding (src/shared/branding.ts).
 */
import { eq, inArray } from "drizzle-orm";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { type Db, settings } from "../db";
import { BRANDING_KEYS, type StoredBranding, storedBrandingFrom } from "../shared/branding";
import type { AppEnv } from "./context";
import {
  type ActivationRules,
  PORTAL_SETTING_KEYS,
  type PortalSettings,
  portalSettingsFrom,
  selfServiceProblem,
} from "./policy";

export async function portalSettings(db: Db): Promise<PortalSettings> {
  const rows = await db
    .select()
    .from(settings)
    .where(inArray(settings.key, Object.values(PORTAL_SETTING_KEYS)));
  return portalSettingsFrom(Object.fromEntries(rows.map((r) => [r.key, r.value])));
}

const ACTIVATION_SINCE = "ACTIVATION_SINCE";

/**
 * The activation rules in effect (policy.ts activationState). Approval counts from the moment it
 * was turned on, so accounts that existed then keep signing in.
 */
export async function activationRules(db: Db): Promise<ActivationRules> {
  const s = await portalSettings(db);
  if (!s.activationRequired) return { since: null, domains: s.autoActivateDomains };
  const row = await db.query.settings.findFirst({ where: eq(settings.key, ACTIVATION_SINCE) });
  return { since: row?.value || new Date(0).toISOString(), domains: s.autoActivateDomains };
}

/** Notes when approval was turned on; called when the switch goes from off to on. */
export const startActivation = (db: Db) => put(db, ACTIVATION_SINCE, new Date().toISOString());

const put = (db: Db, key: string, value: string) =>
  db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });

export async function savePortalSettings(db: Db, patch: Partial<PortalSettings>) {
  for (const [name, value] of Object.entries(patch))
    await put(db, PORTAL_SETTING_KEYS[name as keyof PortalSettings], String(value));
}

/** What the Settings page stored for the branding: "" where the build's default applies. */
export async function storedBranding(db: Db): Promise<StoredBranding> {
  const rows = await db
    .select()
    .from(settings)
    .where(inArray(settings.key, Object.values(BRANDING_KEYS)));
  return storedBrandingFrom(Object.fromEntries(rows.map((r) => [r.key, r.value])));
}

export async function saveBranding(db: Db, patch: Partial<StoredBranding>) {
  for (const [name, value] of Object.entries(patch)) await put(db, BRANDING_KEYS[name as keyof StoredBranding], value);
}

/**
 * Refuses (403) unless the caller, a member without the permission for it, may create one more
 * application or group for themselves. `owned` is how many they own already.
 */
export async function assertSelfService(c: Context<AppEnv>, what: "applications" | "groups", owned: number) {
  const caller = c.get("caller");
  const s = await portalSettings(c.get("db"));
  const enabled = what === "applications" ? s.selfServiceApplications : s.selfServiceGroups;
  const problem = selfServiceProblem({
    what,
    enabled,
    service: Boolean(caller.service),
    // Read from Auth0, never from the token alone, and only when it can still matter.
    emailVerified: enabled && !caller.service ? Boolean((await c.get("auth0").user(caller.sub)).email_verified) : false,
    owned,
    limit: what === "applications" ? s.applicationLimit : s.groupLimit,
  });
  if (problem) throw new HTTPException(403, { message: problem });
}
