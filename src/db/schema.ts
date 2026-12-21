/**
 * IAM portal schema.
 *
 * Auth0 is the source of truth for applications (APIs), permissions, roles and
 * the roles a user effectively holds. D1 stores only what Auth0 cannot:
 * groups, their members/owners and roles, direct role grants, application owners, which
 * application a role belongs to, pending invites and the audit log.
 * After any change here the portal reconciles the affected users in Auth0.
 * User ids are Auth0 user ids (e.g. "google-oauth2|123"); role ids are Auth0 role ids.
 * Timestamps are UTC "YYYY-MM-DD HH:MM:SS" text, comparable with current_timestamp.
 * `expires_at` NULL means no end date; expired rows grant nothing and are
 * removed by the scheduled job (src/api/jobs.ts).
 */
import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

const now = sql`(current_timestamp)`;

export const groups = sqliteTable("groups", {
  id: text().primaryKey(),
  name: text().notNull().unique(),
  description: text().notNull().default(""),
  /**
   * Created by a member for themselves (see portal settings) rather than by someone with
   * groups:write. Its owners may also rename and delete it; other groups only groups:write may.
   */
  selfService: integer("self_service", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull().default(now),
  updatedAt: text("updated_at").notNull().default(now),
});

export const groupMembers = sqliteTable(
  "group_members",
  {
    groupId: text("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    isOwner: integer("is_owner", { mode: "boolean" }).notNull().default(false),
    addedAt: text("added_at").notNull().default(now),
    expiresAt: text("expires_at"),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.userId] }), index("group_members_user_idx").on(t.userId)],
);

export const groupRoles = sqliteTable(
  "group_roles",
  {
    groupId: text("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    roleId: text("role_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.roleId] }), index("group_roles_role_idx").on(t.roleId)],
);

/** Roles granted to a user directly, outside any group. */
export const userRoles = sqliteTable(
  "user_roles",
  {
    userId: text("user_id").notNull(),
    roleId: text("role_id").notNull(),
    expiresAt: text("expires_at"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.roleId] }), index("user_roles_role_idx").on(t.roleId)],
);

/**
 * The owner of an application: the one person who, without any portal permission, may edit it,
 * manage its permissions and roles, and give those roles to groups and users (src/api/grants.ts).
 * An application has at most one owner; a person can own several.
 * `app_key` is the key in the application's Auth0 API identifier, `api://{key}`.
 */
export const applicationOwners = sqliteTable(
  "application_owners",
  {
    appKey: text("app_key").primaryKey(),
    userId: text("user_id").notNull(),
    addedAt: text("added_at").notNull().default(now),
  },
  (t) => [index("application_owners_user_idx").on(t.userId)],
);

/**
 * The application a role belongs to. A role with a row here is an application role: it holds that
 * application's permissions only, and the application's owner manages it and who gets it. A role
 * without one is a combination role (any permissions), managed with roles:write and roles:assign.
 */
export const roleApplications = sqliteTable(
  "role_applications",
  {
    roleId: text("role_id").primaryKey(),
    appKey: text("app_key").notNull(),
    /** Listed for members to ask for (access_requests), when the portal's settings allow requests. */
    requestable: integer({ mode: "boolean" }).notNull().default(false),
  },
  (t) => [index("role_applications_app_idx").on(t.appKey)],
);

/**
 * Someone asking for an application's role, for whoever decides on that application to approve or
 * deny (src/api/routes/requests.ts). The subject is the requester themselves ("user"), a group they
 * own ("group"), or a service account of an application they manage ("service": on approval it is
 * granted the permissions the role holds then, on this application's API).
 * Names are kept as they were when asked, so a request still reads after a rename or a deletion.
 */
export const accessRequests = sqliteTable(
  "access_requests",
  {
    id: text().primaryKey(),
    kind: text({ enum: ["user", "group", "service", "application", "delegated"] }).notNull(),
    /** Auth0 user id, group id, or a client id: the service account's, or the application's own. */
    subjectId: text("subject_id").notNull(),
    subjectLabel: text("subject_label").notNull(),
    /** For a service account: the application it belongs to. */
    subjectApp: text("subject_app"),
    roleId: text("role_id").notNull(),
    roleName: text("role_name").notNull(),
    /** The application the role belongs to: its owner decides. */
    appKey: text("app_key").notNull(),
    reason: text().notNull(),
    /** For a person: the end date asked for. */
    expiresAt: text("expires_at"),
    status: text({ enum: ["pending", "approved", "denied", "cancelled"] })
      .notNull()
      .default("pending"),
    requesterId: text("requester_id").notNull(),
    requesterEmail: text("requester_email"),
    createdAt: text("created_at").notNull().default(now),
    decidedBy: text("decided_by"),
    decidedAt: text("decided_at"),
    note: text().notNull().default(""),
  },
  (t) => [
    index("access_requests_app_idx").on(t.appKey, t.status),
    index("access_requests_requester_idx").on(t.requesterId),
  ],
);

/**
 * Group memberships for people who have not signed in yet, keyed by lowercase email.
 * Applied (turned into group_members rows) when that person first opens the portal
 * with a verified email, or by the scheduled job once Auth0 knows the email.
 */
export const invites = sqliteTable(
  "invites",
  {
    groupId: text("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    email: text().notNull(),
    isOwner: integer("is_owner", { mode: "boolean" }).notNull().default(false),
    /** End date of the membership once applied. */
    expiresAt: text("expires_at"),
    invitedBy: text("invited_by"),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.email] }), index("invites_email_idx").on(t.email)],
);

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    at: text().notNull().default(now),
    actorId: text("actor_id").notNull(),
    actorEmail: text("actor_email"),
    action: text().notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    detail: text({ mode: "json" }).$type<Record<string, unknown>>(),
  },
  (t) => [index("audit_log_at_idx").on(t.at)],
);

/**
 * Deployment settings entered on the first-run setup page (src/setup/), for deployments made with
 * the "Deploy to Cloudflare" button. Keys are the environment variable names they stand in for,
 * e.g. AUTH0_DOMAIN; an environment variable with a value always wins. Never secrets: the Auth0
 * Management credentials stay Worker secrets.
 * Also the portal's own settings, changed on its Settings page (src/api/portal-settings.ts).
 */
export const settings = sqliteTable("settings", {
  key: text().primaryKey(),
  value: text().notNull(),
  updatedAt: text("updated_at").notNull().default(now),
});

/**
 * Counts of what happened in Auth0, per day (UTC), gathered from its logs by the hourly job
 * (src/api/usage.ts). Auth0 keeps logs for a short time only (a day on the free plan) and does not
 * report how much of the monthly machine-token quota is used, so the portal keeps its own tally.
 * `metric`: m2m (machine tokens that count toward the quota), m2m_internal (tokens for Auth0's own
 * APIs, which do not), m2m_failed, login, login_failed, signup. `key` is the Auth0 client.
 */
export const usageDaily = sqliteTable(
  "usage_daily",
  {
    day: text().notNull(),
    metric: text().notNull(),
    key: text().notNull(),
    /** The client's name when last seen, so a deleted client still reads. */
    label: text().notNull().default(""),
    count: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.metric, t.key] }), index("usage_daily_metric_idx").on(t.metric, t.day)],
);
