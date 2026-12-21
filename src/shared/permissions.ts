/**
 * The portal's own permissions, held as scopes on the `api://iam-portal` Auth0 API.
 * Shared by the API (authorization) and the UI (what to show).
 */
export const PORTAL_APP = "iam-portal";

export const P = {
  usersRead: "users:read",
  usersWrite: "users:write",
  groupsRead: "groups:read",
  groupsWrite: "groups:write",
  rolesRead: "roles:read",
  rolesWrite: "roles:write",
  rolesAssign: "roles:assign",
  applicationsRead: "applications:read",
  applicationsWrite: "applications:write",
  auditRead: "audit:read",
  settingsWrite: "settings:write",
} as const;

export type PortalPermission = (typeof P)[keyof typeof P];

export const PORTAL_PERMISSIONS: { value: PortalPermission; description: string }[] = [
  { value: P.usersRead, description: "View users and their access" },
  { value: P.usersWrite, description: "Block and unblock users" },
  { value: P.groupsRead, description: "View all groups" },
  { value: P.groupsWrite, description: "Create, edit and delete groups and manage any group's members" },
  { value: P.rolesRead, description: "View roles" },
  { value: P.rolesWrite, description: "Create, edit and delete roles" },
  { value: P.rolesAssign, description: "Grant roles to users and groups" },
  { value: P.applicationsRead, description: "View applications and their permissions" },
  { value: P.applicationsWrite, description: "Create, edit and delete applications and their permissions" },
  { value: P.auditRead, description: "View the audit log" },
  { value: P.settingsWrite, description: "Change portal settings, such as what members may do themselves" },
];

/** Every application has this permission; holding it (through any role) is what allows signing in. */
export const ACCESS_PERMISSION = "access";

export const AUDIENCE_PREFIX = "api://";
export const audienceOf = (appKey: string) => `${AUDIENCE_PREFIX}${appKey}`;

export const ROLE_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.:-]{0,49}$/;
export const SLUG = /^[a-z0-9][a-z0-9-]{0,48}$/;
export const PERMISSION_VALUE = /^[a-z0-9][a-z0-9-]*(:[a-z0-9][a-z0-9-]*)?$/;
