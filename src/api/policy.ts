/**
 * Pure decision logic, kept free of I/O so it can be unit tested (src/api/policy.test.ts).
 */

/** UTC "YYYY-MM-DD HH:MM:SS": the format SQLite's current_timestamp uses, so strings compare in order. */
export function toDbTime(d: Date) {
  return d.toISOString().replace("T", " ").slice(0, 19);
}

/**
 * Parses an end date from the API. Accepts an ISO date-time ("2027-01-31T23:59:59Z")
 * or a bare date ("2027-01-31", meaning the end of that day, UTC).
 * Returns null for null/empty (no end date); throws a message for anything else invalid.
 */
export function parseExpiry(value: unknown, now = new Date()): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw new Error("must be a date");
  const s = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59Z` : value;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error("is not a valid date");
  if (d.getTime() <= now.getTime()) throw new Error("must be in the future");
  if (d.getTime() > now.getTime() + 5 * 365 * 86_400_000) throw new Error("must be within 5 years");
  return toDbTime(d);
}

export const isActive = (expiresAt: string | null | undefined, now = new Date()) =>
  !expiresAt || expiresAt > toDbTime(now);

export function diffRoles(want: Iterable<string>, have: Iterable<string>) {
  const w = new Set(want);
  const h = new Set(have);
  return { add: [...w].filter((r) => !h.has(r)).sort(), remove: [...h].filter((r) => !w.has(r)).sort() };
}

export const sameList = (a: readonly string[] | undefined, b: readonly string[]) =>
  JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...b].sort());

/**
 * Decides whether a full sync may apply what it found. It protects against the
 * portal wiping Auth0 when its own data is missing or wrong (a fresh or swapped D1
 * database, a bad migration): in that state every user looks like they should
 * lose everything.
 */
export function syncGuard(input: {
  /** Rows in group_members + user_roles. */
  portalGrants: number;
  checked: number;
  /** Users who would lose at least one role or app. */
  losing: number;
  force?: boolean;
}): { ok: true } | { ok: false; reason: string } {
  if (input.losing === 0) return { ok: true };
  if (input.portalGrants === 0)
    return {
      ok: false,
      reason: `The portal database holds no memberships or role grants, but ${input.losing} user(s) would lose access. Refusing: this usually means the database is new or was swapped.`,
    };
  const limit = Math.max(3, Math.ceil(input.checked * 0.25));
  if (input.losing > limit && !input.force)
    return {
      ok: false,
      reason: `${input.losing} of ${input.checked} users would lose access (limit ${limit} without confirmation). Review the drift, then run the sync again with force.`,
    };
  return { ok: true };
}

// --- account linking ---

/** "google-oauth2|123" -> { provider: "google-oauth2", providerUserId: "123" }. */
export function splitUserId(userId: string) {
  const i = userId.indexOf("|");
  if (i <= 0 || i === userId.length - 1) throw new Error(`Not an Auth0 user id: ${userId}`);
  return { provider: userId.slice(0, i), providerUserId: userId.slice(i + 1) };
}

/** When two grants merge, the longer one wins; no end date beats any end date. */
export function laterExpiry(a: string | null, b: string | null) {
  if (a === null || b === null) return null;
  return a > b ? a : b;
}

/**
 * Which of two accounts with the same email stays (the primary) when they are linked:
 * the older one, so existing sessions, ids in other systems and audit history keep pointing at it.
 */
export function pickPrimary<T extends { user_id: string; created_at?: string }>(
  a: T,
  b: T,
): [primary: T, secondary: T] {
  const at = a.created_at ?? "";
  const bt = b.created_at ?? "";
  if (at && bt && at !== bt) return at < bt ? [a, b] : [b, a];
  return a.user_id < b.user_id ? [a, b] : [b, a];
}

/** Why two accounts may not be linked, or null when they may. */
export function linkProblem(
  primary: { user_id: string; email?: string; identities?: unknown[] },
  secondary: { user_id: string; email?: string; identities?: unknown[] },
) {
  if (primary.user_id === secondary.user_id) return "An account cannot be linked to itself";
  const pe = primary.email?.toLowerCase();
  if (!pe || pe !== secondary.email?.toLowerCase()) return "Only accounts with the same email can be linked";
  if ((secondary.identities?.length ?? 1) > 1)
    return "That account already has other sign-in methods linked to it. Unlink them first.";
  return null;
}

// --- reconcile planning ---

export type Plan = {
  userId: string;
  email: string | null;
  add: string[];
  remove: string[];
  groups: string[];
  apps: string[];
  metadataChanged: boolean;
  /** Apps the user would lose; used by the sync safety guard. */
  losesApps: string[];
};

export const planChanges = (p: Plan) => p.add.length > 0 || p.remove.length > 0 || p.metadataChanged;

/** What Auth0 must change so a user matches the portal, from both sides' current state. */
export function planFrom(input: {
  userId: string;
  email?: string | null;
  want: { roleIds: Iterable<string>; groups: string[]; apps: Iterable<string> };
  have: { roleIds: Iterable<string>; groups?: string[]; apps?: string[] };
}): Plan {
  const apps = [...new Set(input.want.apps)].sort();
  const { add, remove } = diffRoles(input.want.roleIds, input.have.roleIds);
  const hadApps = input.have.apps ?? [];
  return {
    userId: input.userId,
    email: input.email ?? null,
    add,
    remove,
    groups: input.want.groups,
    apps,
    metadataChanged: !sameList(input.have.groups, input.want.groups) || !sameList(hadApps, apps),
    losesApps: hadApps.filter((a) => !apps.includes(a)),
  };
}

/**
 * Permissions an access token carries. User tokens list them in `permissions` (RBAC, token
 * dialect access_token_authz). Client-credentials tokens (service accounts) carry the scopes of
 * their client grant in `scope`, and may also list them in `permissions`; both are read.
 */
export function tokenPermissions(payload: Record<string, unknown>): string[] {
  const out = new Set<string>();
  if (Array.isArray(payload.permissions)) for (const p of payload.permissions) if (typeof p === "string") out.add(p);
  if (payload.gty === "client-credentials" && typeof payload.scope === "string")
    for (const s of payload.scope.split(" ")) if (s) out.add(s);
  return [...out];
}

/** The service account's client id, when the token was issued to one (client-credentials grant). */
export function serviceClientId(payload: Record<string, unknown>): string | null {
  if (payload.gty !== "client-credentials") return null;
  if (typeof payload.azp === "string" && payload.azp) return payload.azp;
  return typeof payload.sub === "string" && payload.sub.endsWith("@clients") ? payload.sub.slice(0, -8) : null;
}

/**
 * Portal permissions a caller may not give a service account of the portal itself: those the
 * caller does not hold. Granting the portal's own permissions to a machine is never a way to
 * gain more than you have. For other applications nothing is withheld here (the route already
 * demands applications:write and roles:assign, which can grant any role anyway).
 */
export function withheldPortalPermissions(
  appKey: string,
  portalApp: string,
  wanted: string[],
  held: ReadonlySet<string>,
): string[] {
  return appKey === portalApp ? wanted.filter((p) => !held.has(p)) : [];
}
