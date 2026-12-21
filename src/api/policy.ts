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

/**
 * Why two accounts may not be linked, or null when they may. Both must have proved they own the
 * email: linking an account whose email is not verified would hand this account to whoever signed
 * up with the address (e.g. a password sign-up with someone else's email).
 */
export function linkProblem(
  primary: { user_id: string; email?: string; email_verified?: boolean; identities?: unknown[] },
  secondary: { user_id: string; email?: string; email_verified?: boolean; identities?: unknown[] },
) {
  if (primary.user_id === secondary.user_id) return "An account cannot be linked to itself";
  const pe = primary.email?.toLowerCase();
  if (!pe || pe !== secondary.email?.toLowerCase()) return "Only accounts with the same email can be linked";
  if (!primary.email_verified || !secondary.email_verified)
    return "Only accounts that have both verified the email can be linked";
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

/**
 * Whether a person's token was issued to one of the portal's own clients (its `azp` claim).
 *
 * Auth0 gives any client of the tenant a token for any of its APIs when a person signs in to that
 * client and it asks for the API's audience. Without this check, the sign-in client of any
 * application (which its owner controls, and with self-service any member can register) could ask
 * for the portal's audience and receive a portal token carrying the permissions of whoever signed
 * in to it: an administrator's, for one. Machine tokens are not covered here: those need a client
 * grant on the portal's API, which only the portal's service-account routes make.
 */
export function issuedToPortal(payload: Record<string, unknown>, portalClientIds: readonly string[]): boolean {
  return typeof payload.azp === "string" && payload.azp !== "" && portalClientIds.includes(payload.azp);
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

/**
 * The portal's own permissions (of `portalPermissions`, on the portal API `portalAudience`) that a set
 * of role permissions gives and the caller does not hold. Whoever grants a role, adds a permission to
 * a role or adds someone to a group may only pass on portal permissions they hold themselves, so no
 * delegated permission (roles:write, roles:assign, groups:write, group ownership) leads to more.
 * Other applications' permissions are not limited here.
 */
export function ungrantablePortalPermissions(
  granted: readonly { resource_server_identifier: string; permission_name: string }[],
  portalAudience: string,
  portalPermissions: readonly string[],
  held: ReadonlySet<string>,
): string[] {
  const out = new Set<string>();
  for (const p of granted)
    if (
      p.resource_server_identifier === portalAudience &&
      portalPermissions.includes(p.permission_name) &&
      !held.has(p.permission_name)
    )
      out.add(p.permission_name);
  return [...out].sort();
}

/**
 * What a group owner (without groups:write) may not do to a membership, or null when it is allowed:
 * change their own membership (e.g. lift their own end date), or give access that lasts longer than
 * their own. `expiry` is the end date being set (null: none), or undefined when it is not changing.
 */
export function ownerChangeProblem(input: {
  ownerExpiresAt: string | null;
  self: boolean;
  expiry: string | null | undefined;
}): string | null {
  if (input.self) return "You cannot change your own membership. Ask another owner or an administrator.";
  if (input.expiry === undefined || !input.ownerExpiresAt) return null;
  if (input.expiry === null || input.expiry > input.ownerExpiresAt)
    return `Your own membership ends ${input.ownerExpiresAt} UTC: you can give access until then, not longer.`;
  return null;
}

// --- roles and the application they belong to ---

/** The applications (API identifiers) a set of role permissions comes from. */
export function roleAudiences(perms: readonly { resource_server_identifier: string }[]): string[] {
  return [...new Set(perms.map((p) => p.resource_server_identifier))].sort();
}

/**
 * Why these permissions may not go into a role that belongs to the application `audience`, or null
 * when they may: an application role holds its own application's permissions only. (A role that
 * belongs to no application is a combination role and may hold any.)
 */
export function scopedRoleProblem(
  audience: string,
  perms: readonly { resource_server_identifier: string }[],
): string | null {
  return roleAudiences(perms).some((a) => a !== audience)
    ? "An application role can only hold permissions of its own application"
    : null;
}

// --- portal settings: what members may do themselves ---

export type PortalSettings = {
  /** Any member may register an application and becomes its owner. */
  selfServiceApplications: boolean;
  /** The most applications one member may own through registering them. */
  applicationLimit: number;
  /** Any member may create a group and becomes its owner. */
  selfServiceGroups: boolean;
  /** The most self-service groups one member may own. */
  groupLimit: number;
  /** Members may ask for the roles applications list as requestable. */
  accessRequests: boolean;
  /** New accounts cannot sign in until someone activates them (see activationState). */
  activationRequired: boolean;
  /** Email domains whose verified accounts are activated without anyone approving, e.g. ["acme.com"]. */
  autoActivateDomains: string[];
  /**
   * How long an access token for an application's API lasts, in days. Longer means fewer machine
   * tokens used; a permission taken away takes this long, at most, to stop working.
   */
  tokenLifetimeDays: number;
  /** The tenant's monthly machine-token quota at Auth0, for the dashboard (Auth0 does not report it). */
  m2mMonthlyQuota: number;
  /**
   * An application gets tokens for another application's API on behalf of its signed-in users only
   * once that application's owner approved it (api-access.ts). Off: any application can, which is
   * how Auth0 behaves by itself.
   */
  requireApiGrants: boolean;
};

/** Everything off until an administrator turns it on. */
export const DEFAULT_PORTAL_SETTINGS: PortalSettings = {
  selfServiceApplications: false,
  applicationLimit: 5,
  selfServiceGroups: false,
  groupLimit: 10,
  accessRequests: false,
  activationRequired: false,
  autoActivateDomains: [],
  tokenLifetimeDays: 7,
  m2mMonthlyQuota: 1000,
  requireApiGrants: false,
};

/** Auth0 allows an API's tokens at most 30 days. */
export const TOKEN_LIFETIME_MAX_DAYS = 30;
const QUOTA_MAX = 100_000_000;

/** Rows of the settings table these are kept in. */
export const PORTAL_SETTING_KEYS: Record<keyof PortalSettings, string> = {
  selfServiceApplications: "SELF_SERVICE_APPLICATIONS",
  applicationLimit: "SELF_SERVICE_APPLICATION_LIMIT",
  selfServiceGroups: "SELF_SERVICE_GROUPS",
  groupLimit: "SELF_SERVICE_GROUP_LIMIT",
  accessRequests: "ACCESS_REQUESTS",
  activationRequired: "ACTIVATION_REQUIRED",
  autoActivateDomains: "AUTO_ACTIVATE_DOMAINS",
  tokenLifetimeDays: "TOKEN_LIFETIME_DAYS",
  m2mMonthlyQuota: "M2M_MONTHLY_QUOTA",
  requireApiGrants: "REQUIRE_API_GRANTS",
};

const LIMIT_MAX = 100;
const wholeFrom = (raw: string | undefined, max: number, fallback: number) => {
  const n = Number(raw);
  return raw !== undefined && Number.isInteger(n) && n >= 1 && n <= max ? n : fallback;
};
const limitFrom = (raw: string | undefined, fallback: number) => {
  const n = Number(raw);
  return raw !== undefined && Number.isInteger(n) && n >= 1 && n <= LIMIT_MAX ? n : fallback;
};

/** The settings in effect from their stored rows; anything missing or unreadable is the default. */
export function portalSettingsFrom(stored: Record<string, string | undefined>): PortalSettings {
  const k = PORTAL_SETTING_KEYS;
  const d = DEFAULT_PORTAL_SETTINGS;
  return {
    selfServiceApplications: stored[k.selfServiceApplications] === "true",
    applicationLimit: limitFrom(stored[k.applicationLimit], d.applicationLimit),
    selfServiceGroups: stored[k.selfServiceGroups] === "true",
    groupLimit: limitFrom(stored[k.groupLimit], d.groupLimit),
    accessRequests: stored[k.accessRequests] === "true",
    activationRequired: stored[k.activationRequired] === "true",
    autoActivateDomains: (stored[k.autoActivateDomains] ?? "").split(",").filter(Boolean),
    tokenLifetimeDays: wholeFrom(stored[k.tokenLifetimeDays], TOKEN_LIFETIME_MAX_DAYS, d.tokenLifetimeDays),
    m2mMonthlyQuota: wholeFrom(stored[k.m2mMonthlyQuota], QUOTA_MAX, d.m2mMonthlyQuota),
    requireApiGrants: stored[k.requireApiGrants] === "true",
  };
}

/** A change to the settings from the API: only known keys, switches as booleans, limits 1 to 100. Throws a message. */
export function parsePortalSettings(body: Record<string, unknown>): Partial<PortalSettings> {
  const out: Partial<PortalSettings> = {};
  for (const key of [
    "selfServiceApplications",
    "selfServiceGroups",
    "accessRequests",
    "activationRequired",
    "requireApiGrants",
  ] as const) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== "boolean") throw new Error(`${key} must be true or false`);
    out[key] = body[key];
  }
  for (const key of ["applicationLimit", "groupLimit"] as const) {
    const v = body[key];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > LIMIT_MAX)
      throw new Error(`${key} must be a whole number from 1 to ${LIMIT_MAX}`);
    out[key] = v;
  }
  for (const [key, max] of [
    ["tokenLifetimeDays", TOKEN_LIFETIME_MAX_DAYS],
    ["m2mMonthlyQuota", QUOTA_MAX],
  ] as const) {
    const v = body[key];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > max)
      throw new Error(`${key} must be a whole number from 1 to ${max}`);
    out[key] = v;
  }
  if (body.autoActivateDomains !== undefined) out.autoActivateDomains = parseDomains(body.autoActivateDomains);
  return out;
}

// --- activation: whether a new account may sign in before someone approves it ---

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * Email domains from the API: lowercase, without a leading "@", each a real domain name, no
 * duplicates. Together at most 255 characters, the room Auth0 gives them. Throws a message.
 */
export function parseDomains(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.some((d) => typeof d !== "string"))
    throw new Error("autoActivateDomains must be a list of domains");
  const out: string[] = [];
  for (const entry of raw as string[]) {
    const d = entry.trim().toLowerCase().replace(/^@/, "");
    if (!d) continue;
    if (!DOMAIN.test(d)) throw new Error(`${entry.trim()} is not an email domain such as example.com`);
    if (!out.includes(d)) out.push(d);
  }
  if (out.join(",").length > 255) throw new Error("Too many domains: together they must fit in 255 characters");
  return out;
}

/** `since`: when approval was turned on (ISO), or null while every account may sign in. */
export type ActivationRules = { since: string | null; domains: readonly string[] };
export type ActivationState = "active" | "pending" | "deactivated";

/**
 * Whether an account may sign in. The login action (auth0/actions/rbac-claims.js, activationOf)
 * applies the same rules at every sign-in; keep the two in step.
 *
 *   approval is off                                     active
 *   someone activated or deactivated the account        as they said
 *   created before approval was turned on               active (nobody is locked out by the switch)
 *   verified email in an auto-activated domain          active
 *   otherwise                                           pending, until someone activates it
 */
export function activationState(
  user: { activated?: boolean; createdAt?: string | null; email?: string | null; emailVerified?: boolean },
  rules: ActivationRules,
): ActivationState {
  if (!rules.since) return "active";
  if (user.activated === true) return "active";
  if (user.activated === false) return "deactivated";
  if (user.createdAt && new Date(user.createdAt).getTime() < new Date(rules.since).getTime()) return "active";
  const domain = user.email?.toLowerCase().split("@").pop() ?? "";
  if (user.emailVerified && domain && rules.domains.includes(domain)) return "active";
  return "pending";
}

/**
 * Why a member (someone without the portal permission for it) may not create one more application
 * or group for themselves, or null when they may. `what` names it in the message.
 */
export function selfServiceProblem(input: {
  what: "applications" | "groups";
  enabled: boolean;
  service: boolean;
  emailVerified: boolean;
  owned: number;
  limit: number;
}): string | null {
  const one = input.what === "applications" ? "an application" : "a group";
  if (input.service) return `A service account cannot create ${one} for itself`;
  if (!input.enabled)
    return `Members cannot create ${input.what} themselves: an administrator can turn that on in Settings`;
  if (!input.emailVerified) return `Verify your email address before creating ${one}`;
  if (input.owned >= input.limit)
    return `You already own ${input.owned} ${input.what}, the most a member can create (${input.limit})`;
  return null;
}

// --- usage: what the dashboard counts from Auth0's logs ---

export type UsageMetric = "m2m" | "m2m_internal" | "m2m_failed" | "login" | "login_failed" | "signup";

/**
 * What a log event counts as, or null when it is not counted. A machine token (client-credentials
 * exchange) counts toward Auth0's monthly quota only when it is for one of the tenant's own APIs:
 * tokens for Auth0's own (the Management API, used by the portal and the login action) do not.
 * `internalClients` are the portal's own machine clients, for events that name no audience.
 */
export function usageMetric(
  event: { type: string; audience?: string; client_id?: string },
  tenantDomains: readonly string[],
  internalClients: readonly string[],
): UsageMetric | null {
  switch (event.type) {
    case "seccft": {
      const internal = event.audience
        ? tenantDomains.some((d) => d && event.audience?.startsWith(`https://${d}/`))
        : internalClients.includes(event.client_id ?? "");
      return internal ? "m2m_internal" : "m2m";
    }
    case "feccft":
      return "m2m_failed";
    case "s":
      return "login";
    case "f":
    case "fp":
    case "fu":
      return "login_failed";
    case "ss":
      return "signup";
    default:
      return null;
  }
}

/** Where the month is heading: the count so far, carried at the same daily rate to its last day. */
export function projectMonth(used: number, now: Date): number {
  const days = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  // The part of the month gone by, in days and fractions, never less than an hour.
  const gone = Math.max(1 / 24, now.getUTCDate() - 1 + (now.getUTCHours() * 60 + now.getUTCMinutes()) / 1440);
  return Math.round((used / gone) * days);
}

// --- access requests ---

/** The most requests one person may have waiting at a time. */
export const PENDING_REQUEST_LIMIT = 20;

export type RequestKind = "user" | "group" | "service" | "application" | "delegated";

/**
 * Requests whose subject is a client of another application, not a person or a group:
 *
 *   service      one of its service accounts
 *   application  the application itself, with its own client id and secret (machine tokens)
 *   delegated    the application acting for whoever is signed in to it
 */
export const isClientKind = (kind: RequestKind) => kind === "service" || kind === "application" || kind === "delegated";

/** The kind of Auth0 client grant a request for a client ends in. */
export const grantSubject = (kind: RequestKind): "client" | "user" => (kind === "delegated" ? "user" : "client");

/**
 * Who may decide a request, besides the owner of the role's application: whoever could give the
 * role directly. For a service account that is applications:write and roles:assign, as for any
 * change to what a machine may do; for people and groups roles:assign.
 */
export function decidesByPermission(kind: RequestKind, has: (permission: string) => boolean): boolean {
  return isClientKind(kind) ? has("applications:write") && has("roles:assign") : has("roles:assign");
}

/**
 * What an approved request gives a service account on the application's API: what it has already
 * plus the role's permissions of that application (never another application's).
 */
export function grantedScopes(
  current: readonly string[],
  rolePermissions: readonly { resource_server_identifier: string; permission_name: string }[],
  audience: string,
): { scope: string[]; added: string[] } {
  const wanted = rolePermissions.filter((p) => p.resource_server_identifier === audience).map((p) => p.permission_name);
  const added = [...new Set(wanted)].filter((p) => !current.includes(p)).sort();
  return { scope: [...current, ...added], added };
}

/** Application keys a member cannot register: they read as the portal or the sign-in service itself. */
export const RESERVED_APP_KEYS: readonly string[] = ["admin", "api", "auth", "auth0", "iam", "login", "portal", "sso"];

/**
 * Group names a member cannot take for their own group. Group names reach applications in the
 * `groups` claim, and these are the ones an application is most likely to give power to by name.
 */
export const RESERVED_GROUP_NAMES: readonly string[] = [
  "admin",
  "admins",
  "administrator",
  "administrators",
  "everyone",
  "owner",
  "owners",
  "root",
  "staff",
  "superuser",
  "superusers",
];

/** A sign-in or launch URL: https, or http on this machine (local development). */
export function urlProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "is not a valid URL";
  }
  if (url.protocol === "https:") return null;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol === "http:" && local) return null;
  return "must use https";
}

/**
 * The clients an application can have, by how each proves itself to Auth0:
 *
 *   web      a server keeps a secret; signs people in and can call as itself
 *   spa      runs in the browser, no secret (PKCE); signs people in
 *   native   a mobile or desktop app, no secret (PKCE); signs people in
 *   machine  a script, job or service with a secret; never signs anyone in, only calls as itself
 *
 * Calling as itself is the client-credentials grant, which needs a secret: a public client (spa,
 * native) cannot. Acting for whoever is signed in needs someone to sign in: a machine cannot.
 */
export type ClientType = "web" | "spa" | "native" | "machine";
export const CLIENT_TYPES: readonly ClientType[] = ["web", "spa", "native", "machine"];
export const isPublicClient = (type: ClientType) => type === "spa" || type === "native";
export const hasSecret = (type: ClientType) => !isPublicClient(type);
export const signsIn = (type: ClientType) => type !== "machine";

/** The most clients an application's owner can make for it; applications:write may go past it. */
export const OWNER_CLIENT_LIMIT = 10;

/** The type of a client as Auth0 holds it. One whose type Auth0 leaves out counts as a web application. */
export function clientTypeOf(c: { app_type?: string; token_endpoint_auth_method?: string }): ClientType {
  if (c.app_type === "non_interactive") return "machine";
  if (c.app_type === "native") return "native";
  if (c.app_type === "spa" || c.token_endpoint_auth_method === "none") return "spa";
  return "web";
}

/**
 * What Auth0 is told for a client of this type. A browser app also names the origins it runs on,
 * taken from its callback URLs, or Auth0 refuses its token requests from the page.
 */
export function clientTypeSettings(type: ClientType, callbacks: readonly string[]) {
  if (type === "machine") return { app_type: "non_interactive", token_endpoint_auth_method: "client_secret_post" };
  if (type === "web") return { app_type: "regular_web", token_endpoint_auth_method: "client_secret_post" };
  if (type === "native") return { app_type: "native", token_endpoint_auth_method: "none" };
  const origins = new Set<string>();
  for (const u of callbacks) {
    try {
      origins.add(new URL(u).origin);
    } catch {
      // Not a URL: validated before it gets here, and no origin to add either way.
    }
  }
  return { app_type: "spa", token_endpoint_auth_method: "none", web_origins: [...origins].sort() };
}

/**
 * Whether a client can be the subject of a request of this kind, or the reason it cannot.
 * "service" is the older name for a machine client's request as itself.
 */
export function clientRequestProblem(kind: RequestKind, type: ClientType): string | null {
  if (kind === "delegated")
    return signsIn(type) ? null : "A machine client signs nobody in, so it has no users to act for";
  if (kind === "application" || kind === "service")
    return hasSecret(type)
      ? null
      : "A public client has no secret, so it cannot call as itself, only for its signed-in users. Add a machine or web client for the part that runs on a server.";
  return "Only a request for an application names a client";
}
