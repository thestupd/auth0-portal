/**
 * Minimal Auth0 Management API client (plain fetch, Workers friendly).
 * Uses the Management M2M app's client-credentials token, cached per isolate.
 */
import { HTTPException } from "hono/http-exception";

// `Env` (Worker bindings) is the global type generated from cloudflare.config.ts into .cloudflare/types.

export type Scope = { value: string; description?: string };
export type ResourceServer = {
  id: string;
  name: string;
  identifier: string;
  scopes?: Scope[];
  is_system?: boolean;
  /** Seconds an access token for this API lasts. */
  token_lifetime?: number;
  /**
   * Which clients may get this API's tokens. For people: "allow_all" (any client of the tenant,
   * Auth0's default) or "require_client_grant" (only clients holding a user grant here).
   */
  subject_type_authorization?: { user?: { policy?: string }; client?: { policy?: string } };
};
export type Client = {
  client_id: string;
  name: string;
  description?: string;
  app_type?: string;
  token_endpoint_auth_method?: string;
  grant_types?: string[];
  callbacks?: string[];
  allowed_logout_urls?: string[];
  client_metadata?: Record<string, string>;
  logo_uri?: string;
};
/**
 * Lets a client get access tokens for one API, with these scopes: as itself with the
 * client-credentials grant (subject_type "client", also when Auth0 leaves the field out), or for
 * the person signed in to it ("user"). A client can hold one of each on an API.
 */
export type ClientGrant = {
  id: string;
  client_id: string;
  audience: string;
  scope: string[];
  subject_type?: "client" | "user";
};
export type Role = { id: string; name: string; description?: string };
export type RolePermission = { permission_name: string; resource_server_identifier: string; description?: string };
export type User = {
  user_id: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
  blocked?: boolean;
  last_login?: string;
  logins_count?: number;
  created_at?: string;
  app_metadata?: { groups?: string[]; apps?: string[]; activated?: boolean };
  identities?: Identity[];
};
/** One sign-in method of a user. identities[0] is the primary account's own. */
export type Identity = {
  connection: string;
  provider: string;
  user_id: string;
  isSocial?: boolean;
  profileData?: { email?: string; email_verified?: boolean; name?: string };
};

export type LogEvent = {
  log_id?: string;
  date: string;
  type: string;
  description?: string;
  client_id?: string;
  client_name?: string;
  /** For a token exchange: the API the token is for. */
  audience?: string;
  connection?: string;
  ip?: string;
  user_id?: string;
  user_name?: string;
  user_agent?: string;
  location_info?: { city_name?: string; country_name?: string };
};

let cached: { token: string; exp: number; key: string } | null = null;

/**
 * Short-lived cache for lists that change rarely and are read on almost every request
 * (APIs, clients, roles, role permissions). Per isolate, 60 s; any write through this client to
 * one of those endpoints clears it, so the portal's own edits show up at once in the same isolate.
 */
const LIST_TTL_MS = 60_000;
const listCache = new Map<string, { exp: number; value: Promise<unknown> }>();
const CACHED_WRITES = /^(resource-servers|clients|roles)\b/;
export const clearListCache = () => listCache.clear();

export class Auth0 {
  constructor(private env: Env) {}

  private async token() {
    const key = this.env.AUTH0_MGMT_CLIENT_ID;
    if (cached && cached.key === key && cached.exp > Date.now() + 60_000) return cached.token;
    const res = await fetch(`https://${this.env.AUTH0_DOMAIN}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "client_credentials",
        client_id: this.env.AUTH0_MGMT_CLIENT_ID,
        client_secret: this.env.AUTH0_MGMT_CLIENT_SECRET,
        audience: `https://${this.env.AUTH0_DOMAIN}/api/v2/`,
      }),
    });
    const body = (await res.json()) as { access_token?: string; expires_in?: number; error_description?: string };
    if (!body.access_token)
      throw new HTTPException(502, { message: `Auth0 management token: ${body.error_description}` });
    cached = { token: body.access_token, exp: Date.now() + (body.expires_in ?? 3600) * 1000, key };
    return cached.token;
  }

  async call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    if (method !== "GET" && CACHED_WRITES.test(path)) listCache.clear();
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`https://${this.env.AUTH0_DOMAIN}/api/v2/${path}`, {
        method,
        headers: { authorization: `Bearer ${await this.token()}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.status === 429 && attempt < 4) {
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        continue;
      }
      const text = await res.text();
      if (!res.ok) {
        let message = text;
        try {
          message = (JSON.parse(text) as { message?: string }).message ?? text;
        } catch {}
        const status = res.status === 404 ? 404 : res.status === 409 ? 409 : res.status === 400 ? 400 : 502;
        throw new HTTPException(status, { message: `Auth0: ${message}` });
      }
      return (text ? JSON.parse(text) : null) as T;
    }
  }

  /** Reads every page of a page/per_page list endpoint. */
  async all<T>(path: string, key: string): Promise<T[]> {
    const out: T[] = [];
    const sep = path.includes("?") ? "&" : "?";
    for (let page = 0; ; page++) {
      const res = await this.call<Record<string, T[]>>(
        "GET",
        `${path}${sep}per_page=100&page=${page}&include_totals=true`,
      );
      const items = res[key] ?? [];
      out.push(...items);
      if (items.length < 100) return out;
    }
  }

  /** `all()` through the short-lived list cache (see LIST_TTL_MS). */
  private cachedAll<T>(path: string, key: string): Promise<T[]> {
    const hit = listCache.get(path);
    if (hit && hit.exp > Date.now()) return hit.value as Promise<T[]>;
    const value = this.all<T>(path, key);
    listCache.set(path, { exp: Date.now() + LIST_TTL_MS, value });
    value.catch(() => listCache.delete(path)); // never cache a failure
    return value;
  }

  // --- resource servers (applications) ---
  resourceServers = () => this.cachedAll<ResourceServer>("resource-servers", "resource_servers");
  clients = () =>
    this.cachedAll<Client>(
      "clients?fields=client_id,name,description,app_type,token_endpoint_auth_method,callbacks,allowed_logout_urls,client_metadata,logo_uri&include_fields=true",
      "clients",
    );

  /** Client grants for one API (audience). Uncached: they are only read on service-account pages. */
  clientGrants = (audience: string) =>
    this.all<ClientGrant>(`client-grants?audience=${encodeURIComponent(audience)}`, "client_grants");

  // --- roles ---
  roles = () => this.cachedAll<Role>("roles", "roles");
  role = (id: string) => this.call<Role>("GET", `roles/${encodeURIComponent(id)}`);
  rolePermissions = (id: string) =>
    this.cachedAll<RolePermission>(`roles/${encodeURIComponent(id)}/permissions`, "permissions");

  // --- users ---
  user = (id: string) => this.call<User>("GET", `users/${encodeURIComponent(id)}`);
  userRoles = (id: string) => this.all<Role>(`users/${encodeURIComponent(id)}/roles`, "roles");
  userPermissions = (id: string) =>
    this.all<RolePermission>(`users/${encodeURIComponent(id)}/permissions`, "permissions");
  usersByEmail = (email: string) => this.call<User[]>("GET", `users-by-email?email=${encodeURIComponent(email)}`);

  /** Users holding a role directly in Auth0. */
  roleUsers = (id: string) => this.all<User>(`roles/${encodeURIComponent(id)}/users`, "users");

  /** Every user matching a Lucene query (Auth0 caps search results at 1000). */
  async searchAllUsers(q: string, fields = "user_id,email"): Promise<User[]> {
    const out: User[] = [];
    for (let page = 0; page < 10; page++) {
      const params = new URLSearchParams({ search_engine: "v3", per_page: "100", page: String(page), q, fields });
      const res = await this.call<User[]>("GET", `users?${params}`);
      out.push(...res);
      if (res.length < 100) break;
    }
    return out;
  }

  /** The user that holds this sign-in identity, linked or not (search v3). */
  async userByIdentity(provider: string, providerUserId: string): Promise<User | undefined> {
    const q = `identities.provider:"${provider}" AND identities.user_id:"${providerUserId.replace(/"/g, '\\"')}"`;
    const res = await this.call<User[]>(
      "GET",
      `users?${new URLSearchParams({ search_engine: "v3", per_page: "2", q, fields: "user_id,email,identities" })}`,
    );
    return res.find((u) => u.identities?.some((i) => i.provider === provider && i.user_id === providerUserId));
  }

  /** Links `secondary` into `primary`: the secondary account stops existing, its sign-in method moves over. */
  linkUser = (primaryId: string, secondary: { provider: string; providerUserId: string }) =>
    this.call<Identity[]>("POST", `users/${encodeURIComponent(primaryId)}/identities`, {
      provider: secondary.provider,
      user_id: secondary.providerUserId,
    });

  /** Splits a linked sign-in method back out into its own (new, empty) account. */
  unlinkIdentity = (primaryId: string, provider: string, providerUserId: string) =>
    this.call<Identity[]>(
      "DELETE",
      `users/${encodeURIComponent(primaryId)}/identities/${encodeURIComponent(provider)}/${encodeURIComponent(providerUserId)}`,
    );

  /** Newest first. */
  userLogs = (id: string, take = 30) =>
    this.call<LogEvent[]>("GET", `users/${encodeURIComponent(id)}/logs?per_page=${take}&page=0&sort=date:-1`);
  clientLogs = (clientId: string, take = 30) =>
    this.call<LogEvent[]>(
      "GET",
      `logs?${new URLSearchParams({ q: `client_id:"${clientId}"`, per_page: String(take), page: "0", sort: "date:-1" })}`,
    );

  /** The oldest log event Auth0 still keeps, or undefined when there is none. */
  oldestLog = async () =>
    (await this.call<LogEvent[]>("GET", "logs?per_page=1&page=0&sort=date:1"))[0] as LogEvent | undefined;
  /** Up to 100 log events after the one with this id, oldest first (Auth0's checkpoint paging). */
  logsAfter = (logId: string) =>
    this.call<LogEvent[]>("GET", `logs?${new URLSearchParams({ from: logId, take: "100" })}`);

  /** Signs the user out everywhere: ends Auth0 sessions and revokes refresh tokens. */
  async revokeSessions(id: string) {
    const path = `users/${encodeURIComponent(id)}`;
    const errors: string[] = [];
    for (const sub of ["sessions", "refresh-tokens"]) {
      try {
        await this.call("DELETE", `${path}/${sub}`);
      } catch (e) {
        errors.push(`${sub}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return errors;
  }

  async searchUsers(q: string, page: number, opts: { undecidedSince?: string | null } = {}) {
    const query = q.trim() ? `email:*${escapeLucene(q.trim())}* OR name:*${escapeLucene(q.trim())}*` : "";
    const params = new URLSearchParams({
      search_engine: "v3",
      per_page: "50",
      page: String(page),
      include_totals: "true",
      sort: "email:1",
      fields: "user_id,email,email_verified,name,picture,blocked,last_login,logins_count,created_at,app_metadata",
    });
    // Accounts nobody decided on, made since approval was turned on: the ones that may be waiting.
    const undecided = opts.undecidedSince
      ? `created_at:[${opts.undecidedSince} TO *] AND NOT _exists_:app_metadata.activated`
      : "";
    const both = [query && `(${query})`, undecided].filter(Boolean).join(" AND ");
    if (both) params.set("q", both);
    return this.call<{ users: User[]; total: number }>("GET", `users?${params}`);
  }

  /** Looks up many users by id in one search call. Unknown ids are skipped. */
  async usersById(ids: string[], fields = "user_id,email,name,picture,blocked"): Promise<Map<string, User>> {
    const map = new Map<string, User>();
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      const q = `user_id:(${chunk.map((id) => `"${id.replace(/"/g, '\\"')}"`).join(" OR ")})`;
      const res = await this.call<User[]>(
        "GET",
        `users?search_engine=v3&per_page=50&fields=${fields}&q=${encodeURIComponent(q)}`,
      );
      for (const u of res) map.set(u.user_id, u);
    }
    return map;
  }
}

const escapeLucene = (s: string) => s.replace(/([+\-&|!(){}[\]^"~*?:\\/ ])/g, "\\$1");
