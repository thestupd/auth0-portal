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
