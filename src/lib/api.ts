import { useAuth0 } from "@auth0/auth0-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { toast } from "sonner";
import type { PortalPermission } from "@/shared/permissions";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body?: unknown,
  ) {
    super(message);
  }
}

/** Auth0 errors that mean the session is gone and the user must sign in again. */
const SESSION_ENDED = new Set(["login_required", "consent_required", "missing_refresh_token", "invalid_grant"]);

/** fetch() against /api with the caller's access token. Re-authenticates when the session has ended. */
export function useApi() {
  const { getAccessTokenSilently, loginWithRedirect } = useAuth0();
  return useCallback(
    async <T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> => {
      let token: string | undefined;
      try {
        token = await getAccessTokenSilently();
      } catch (e) {
        if (SESSION_ENDED.has((e as { error?: string }).error ?? "")) {
          await loginWithRedirect({ appState: { returnTo: window.location.pathname + window.location.search } });
        }
        throw e;
      }
      const res = await fetch(`/api${path}`, {
        method: init.method ?? "GET",
        headers: {
          authorization: `Bearer ${token}`,
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
      const text = await res.text();
      const body = text ? JSON.parse(text) : null;
      if (res.status === 401) {
        await loginWithRedirect({ appState: { returnTo: window.location.pathname + window.location.search } });
      }
      if (!res.ok) throw new ApiError(res.status, body?.error ?? res.statusText, body);
      // 207: the change was saved but some users could not be synced to Auth0.
      if (res.status === 207) {
        throw new ApiError(
          207,
          `Saved, but ${body?.failed?.length ?? "some"} user(s) could not be updated in Auth0. Open them and press "Sync".`,
          body,
        );
      }
      return body as T;
    },
    [getAccessTokenSilently, loginWithRedirect],
  );
}

export function useGet<T>(path: string | null) {
  const api = useApi();
  return useQuery({ queryKey: [path], queryFn: () => api<T>(path ?? ""), enabled: path !== null });
}

/**
 * A mutation that shows a toast on success/failure and refreshes every query
 * afterwards (the data set is small, so precise invalidation isn't worth it).
 */
export function useAction<V = void, R = unknown>(
  fn: (api: ReturnType<typeof useApi>, vars: V) => Promise<R>,
  messages: { success?: string | ((r: R, v: V) => string) } = {},
) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: V) => fn(api, vars),
    onSuccess: (r, v) => {
      const m = typeof messages.success === "function" ? messages.success(r, v) : messages.success;
      if (m) toast.success(m);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
    onSettled: () => qc.invalidateQueries(),
  });
}

// --- shapes returned by the API ---
export type Perm = { app: string; value: string };
export type Me = UserDetail & {
  portalPermissions: PortalPermission[];
  /** Keys of the applications this person owns: they manage them, their roles and who gets those. */
  ownedApps: string[];
  /** What the portal's settings let every member do themselves. */
  selfService: { applications: boolean; groups: boolean; requests: boolean; activation: boolean; apiGrants: boolean };
  launchable: { key: string; name: string; description: string; launchUrl: string }[];
  canClaimAdmin: boolean;
};
export type UserSummary = {
  userId: string;
  email: string | null;
  name: string | null;
  picture: string | null;
  blocked: boolean;
  /** "pending": waits for approval before it can sign in. Always "active" while approval is off. */
  activation: "active" | "pending" | "deactivated";
  lastLogin: string | null;
  groups: string[];
};
export type UserDetail = Omit<UserSummary, "groups"> & {
  createdAt: string | null;
  connection: string | null;
  emailVerified: boolean;
  /** Sign-in methods on this account; the first is its own. */
  identities: {
    provider: string;
    providerUserId: string;
    connection: string;
    email: string | null;
    primary: boolean;
  }[];
  /** Other, separate accounts with the same email (link candidates). */
  sameEmail: {
    userId: string;
    connection: string | null;
    emailVerified: boolean;
    blocked: boolean;
    lastLogin: string | null;
    createdAt: string | null;
    linkedMethods: number;
  }[];
  groups: { id: string; name: string; isOwner: boolean; expiresAt: string | null }[];
  apps: string[];
  roles: { id: string; name: string; direct: boolean; viaGroups: string[] }[];
  directRoleIds: string[];
  directRoles: { roleId: string; expiresAt: string | null }[];
  permissions: Perm[];
};
export type GroupSummary = {
  id: string;
  name: string;
  description: string;
  members: number;
  roles: number;
  owned: boolean;
};
export type GroupDetail = {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  /** Created by a member for themselves: its owners may also rename and delete it. */
  selfService: boolean;
  canManageMembers: boolean;
  canEdit: boolean;
  canAssignRoles: boolean;
  members: {
    userId: string;
    email: string | null;
    name: string | null;
    picture: string | null;
    isOwner: boolean;
    addedAt: string;
    expiresAt: string | null;
  }[];
  invites: { email: string; isOwner: boolean; expiresAt: string | null; createdAt: string }[];
  roles: { id: string; name: string }[];
};
export type RoleSummary = {
  id: string;
  name: string;
  description: string;
  /** The application the role belongs to; null for a combination role. */
  app: string | null;
  groups: number;
  directUsers: number;
};
export type RoleDetail = {
  id: string;
  name: string;
  description: string;
  /** The application the role belongs to; null for a combination role. */
  app: string | null;
  /** Listed for members to ask for. */
  requestable: boolean;
  /** Whether the caller may rename it, change its permissions and delete it. */
  canEdit: boolean;
  /** Whether the caller may give it to groups and users. */
  canGrant: boolean;
  permissions: Perm[];
  groups: { id: string; name: string }[];
  directUsers: { userId: string; email: string | null; name: string | null; expiresAt: string | null }[];
};
export type AppOwner = {
  userId: string;
  email: string | null;
  name: string | null;
  picture: string | null;
  addedAt: string;
};
export type AppRole = { id: string; name: string; description: string };
export type Application = {
  key: string;
  name: string;
  audience: string;
  permissions: { value: string; description?: string }[];
  builtIn: boolean;
  client: {
    clientId: string;
    /** web keeps a secret; spa and native are public and cannot call anything as themselves. */
    type: ClientType;
    description: string;
    launchUrl: string;
    callbacks: string[];
    logoutUrls: string[];
  } | null;
};
export type ClientType = "web" | "spa" | "native" | "machine";
export const CLIENT_TYPE_LABEL: Record<ClientType, string> = {
  web: "Web application (a server keeps a secret)",
  spa: "Single-page app (runs in the browser, no secret)",
  native: "Native app (mobile or desktop, no secret)",
  machine: "Machine (a job, script or service; signs nobody in)",
};
export const CLIENT_TYPE_SHORT: Record<ClientType, string> = {
  web: "Web application",
  spa: "Single-page app",
  native: "Native app",
  machine: "Machine",
};
/** The types people sign in through; a machine client only calls as itself. */
export const SIGN_IN_TYPES: readonly ClientType[] = ["web", "spa", "native"];
export const clientHasSecret = (t: ClientType) => t === "web" || t === "machine";
/** One of an application's clients (GET /applications/:key/clients). */
export type AppClient = {
  clientId: string;
  name: string;
  description: string;
  type: ClientType;
  /** The sign-in client made with the application: edited in the card above the list. */
  primary: boolean;
  callbacks: string[];
  logoutUrls: string[];
  /** What it may do on the application's own API as itself. */
  permissions: string[];
};
export type ServiceAccount = { clientId: string; name: string; description: string; permissions: string[] };
export type ServiceAccountCredentials = { clientId: string; clientSecret: string; tokenUrl: string; audience: string };
export type AuditEntry = {
  id: number;
  at: string;
  actor: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: Record<string, unknown> | null;
};
export type SyncResult = {
  at: string;
  actor?: string;
  applied: boolean;
  blockedReason?: string;
  checked: number;
  drift: { userId: string; email: string | null; add: string[]; remove: string[]; losesApps: string[] }[];
  failed: { userId: string; error: string }[];
};
export type OffboardResult = {
  removedGroups: number;
  removedRoles: number;
  removedInvites: number;
  problems: string[];
};

export type BrandingValues = {
  appName: string;
  logoUrl: string;
  orgName: string;
  ssoName: string;
  supportEmail: string;
  legalUpdated: string;
  loginLogoUrl: string;
  tenantLogoUrl: string;
};
export type PortalSettings = {
  selfServiceApplications: boolean;
  applicationLimit: number;
  selfServiceGroups: boolean;
  groupLimit: number;
  accessRequests: boolean;
  activationRequired: boolean;
  autoActivateDomains: string[];
  tokenLifetimeDays: number;
  m2mMonthlyQuota: number;
  requireApiGrants: boolean;
  /** What is stored; "" where the default applies. */
  branding: BrandingValues;
  brandingDefaults: BrandingValues;
};

export type AccessRequest = {
  id: string;
  /** application: an application as itself; delegated: an application acting for its signed-in users. */
  kind: "user" | "group" | "service" | "application" | "delegated";
  subjectId: string;
  subjectLabel: string;
  /** For a service account or an application: the application asking. */
  subjectApp: string | null;
  roleId: string;
  roleName: string;
  appKey: string;
  reason: string;
  expiresAt: string | null;
  status: "pending" | "approved" | "denied" | "cancelled";
  requesterEmail: string | null;
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  note: string;
  mine: boolean;
  canDecide: boolean;
};
export type AccessRequests = { enabled: boolean; mine: AccessRequest[]; inbox: AccessRequest[] };
export type RequestCatalog = {
  key: string;
  name: string;
  roles: { id: string; name: string; description: string }[];
}[];
/** Another application's client that may call this application's API. */
export type ExternalAccess = {
  clientId: string;
  name: string;
  app: string;
  kind: "application" | "delegated";
  permissions: string[];
};
/** What an application's clients may call besides its own API. */
export type ApiAccess = {
  hasClient: boolean;
  /** A client without a secret: it acts for its signed-in users only. */
  public: boolean;
  clientId: string | null;
  audience: string;
  /** What the application may do on its own API as itself. */
  own: string[];
  enforced: boolean;
  tokenUrl: string;
  access: {
    clientId: string;
    client: string;
    app: string;
    name: string;
    kind: "application" | "delegated";
    permissions: string[];
  }[];
};

export type Dashboard = {
  month: string;
  quota: number;
  used: number;
  projected: number;
  internal: number;
  failed: number;
  tokenLifetimeDays: number;
  countingSince: string | null;
  collectedAt: string | null;
  monthLogins: number;
  monthFailedLogins: number;
  monthSignups: number;
  daily: { day: string; m2m: number; logins: number; failedLogins: number; signups: number }[];
  topClients: { clientId: string; name: string; count: number; app: string | null; deleted: boolean }[];
  totals: {
    users: number;
    groups: number;
    roles: number;
    applications: number;
    serviceAccounts: number;
    pendingRequests: number;
  };
};
