/**
 * Usage: what the Dashboard shows, and the lifetime of application tokens.
 *
 * Auth0 counts every machine token (client-credentials exchange) for one of the tenant's own APIs
 * toward a monthly quota (1,000 on the free plan) and refuses more once it is used up, but offers
 * no way to read how much is left. Its logs are also kept only briefly. So the hourly job reads
 * the logs since it last looked and adds them up per day and client (usage_daily): machine tokens,
 * sign-ins, failed sign-ins and sign-ups. Counting starts with the oldest log Auth0 still has when
 * the job first runs.
 *
 * The cheapest way to use fewer machine tokens is to make each last longer: the portal's settings
 * give the lifetime of access tokens for application APIs (7 days unless changed), applied to
 * every application's API. The portal's own API keeps its short lifetime (src/setup/auth0-setup.ts).
 */
import { and, count, eq, gte, sql } from "drizzle-orm";
import { accessRequests, type Db, groups, settings, usageDaily } from "../db";
import { AUDIENCE_PREFIX } from "../shared/permissions";
import type { Auth0, ResourceServer } from "./auth0";
import { portalAudience } from "./grants";
import { projectMonth, type UsageMetric, usageMetric } from "./policy";
import { portalSettings } from "./portal-settings";
import { SERVICE_ACCOUNT_OF } from "./service-accounts";

const CHECKPOINT = "USAGE_LOG_CHECKPOINT";
const COLLECTED_AT = "USAGE_COLLECTED_AT";
/** Pages of 100 log events read in one run; the rest waits for the next. */
const MAX_PAGES = 100;

const setting = async (db: Db, key: string) =>
  (await db.query.settings.findFirst({ where: eq(settings.key, key) }))?.value ?? null;
const putSetting = (db: Db, key: string, value: string) =>
  db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });

/** Reads Auth0's logs since the last run and adds them to the daily counts. Returns how many events it read. */
export async function collectUsage(db: Db, auth0: Auth0, env: Env): Promise<number> {
  let checkpoint = await setting(db, CHECKPOINT);
  let read = 0;
  // The portal's own machine clients ask only for Auth0's Management API.
  const internal = (await auth0.clients())
    .filter((c) => c.client_metadata?.iam_portal === "action")
    .map((c) => c.client_id)
    .concat(env.AUTH0_MGMT_CLIENT_ID ?? []);
  const domains = [env.AUTH0_DOMAIN, env.AUTH0_LOGIN_DOMAIN].filter(Boolean);

  const add = async (events: Awaited<ReturnType<Auth0["logsAfter"]>>) => {
    const tally = new Map<string, { day: string; metric: UsageMetric; key: string; label: string; count: number }>();
    for (const e of events) {
      const metric = usageMetric(e, domains, internal);
      if (!metric || !e.date) continue;
      const row = { day: e.date.slice(0, 10), metric, key: e.client_id ?? "", label: e.client_name ?? "", count: 1 };
      const id = `${row.day} ${metric} ${row.key}`;
      const have = tally.get(id);
      if (have) have.count += 1;
      else tally.set(id, row);
    }
    const last = events[events.length - 1]?.log_id;
    if (!last) return;
    // One batch per page: the counts and the place reached are saved together or not at all.
    const writes = [...tally.values()].map((row) =>
      db
        .insert(usageDaily)
        .values(row)
        .onConflictDoUpdate({
          target: [usageDaily.day, usageDaily.metric, usageDaily.key],
          set: { count: sql`${usageDaily.count} + ${row.count}`, label: row.label },
        }),
    );
    await db.batch([putSetting(db, CHECKPOINT, last), ...writes]);
    checkpoint = last;
    read += events.length;
  };

  if (!checkpoint) {
    const oldest = await auth0.oldestLog();
    if (!oldest?.log_id) return 0;
    await add([oldest]);
  }
  for (let page = 0; page < MAX_PAGES && checkpoint; page++) {
    const events = await auth0.logsAfter(checkpoint);
    if (!events.length) break;
    await add(events);
    if (events.length < 100) break;
  }
  await putSetting(db, COLLECTED_AT, new Date().toISOString());
  return read;
}

/** The application APIs: every `api://` one but the portal's own. */
export const applicationApis = async (auth0: Auth0, env: Env) =>
  (await auth0.resourceServers()).filter(
    (s) => s.identifier.startsWith(AUDIENCE_PREFIX) && s.identifier !== portalAudience(env),
  );

/** Seconds an application API's access tokens last, from the portal's settings. */
export const tokenLifetimeSeconds = async (db: Db) => (await portalSettings(db)).tokenLifetimeDays * 86400;

/**
 * Makes every application API issue tokens of the configured lifetime. Returns how many it changed.
 * Tokens already issued keep the lifetime they were made with.
 */
export async function applyTokenLifetime(db: Db, auth0: Auth0, env: Env): Promise<number> {
  const want = await tokenLifetimeSeconds(db);
  let changed = 0;
  for (const rs of await applicationApis(auth0, env)) {
    const current =
      rs.token_lifetime ?? (await auth0.call<ResourceServer>("GET", `resource-servers/${rs.id}`)).token_lifetime;
    if (current === want) continue;
    await auth0.call("PATCH", `resource-servers/${rs.id}`, { token_lifetime: want });
    changed++;
  }
  return changed;
}

const DAYS_SHOWN = 30;
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** Everything the Dashboard shows. */
export async function dashboard(db: Db, auth0: Auth0, env: Env) {
  const now = new Date();
  const month = dayOf(now).slice(0, 7);
  const from = dayOf(new Date(now.getTime() - (DAYS_SHOWN - 1) * 86_400_000));
  const since = from < `${month}-01` ? from : `${month}-01`;
  const [rows, s, collectedAt, [first], [groupCount], [waiting], users, clients, roles, apis] = await Promise.all([
    db.select().from(usageDaily).where(gte(usageDaily.day, since)),
    portalSettings(db),
    setting(db, COLLECTED_AT),
    db.select({ day: sql<string | null>`min(${usageDaily.day})` }).from(usageDaily),
    db.select({ n: count() }).from(groups),
    db
      .select({ n: count() })
      .from(accessRequests)
      .where(and(eq(accessRequests.status, "pending"))),
    auth0.searchUsers("", 0),
    auth0.clients(),
    auth0.roles(),
    applicationApis(auth0, env),
  ]);

  const inMonth = rows.filter((r) => r.day.startsWith(month));
  const sum = (list: typeof rows, metric: UsageMetric) =>
    list.filter((r) => r.metric === metric).reduce((n, r) => n + r.count, 0);
  const used = sum(inMonth, "m2m");

  const days = Array.from({ length: DAYS_SHOWN }, (_, i) =>
    dayOf(new Date(now.getTime() - (DAYS_SHOWN - 1 - i) * 86_400_000)),
  );
  const daily = days.map((day) => {
    const on = rows.filter((r) => r.day === day);
    return {
      day,
      m2m: sum(on, "m2m"),
      logins: sum(on, "login"),
      failedLogins: sum(on, "login_failed"),
      signups: sum(on, "signup"),
    };
  });

  // Who used the month's machine tokens, most first.
  const byClient = new Map<string, { clientId: string; name: string; count: number }>();
  for (const r of inMonth.filter((x) => x.metric === "m2m")) {
    const have = byClient.get(r.key) ?? { clientId: r.key, name: r.label, count: 0 };
    have.count += r.count;
    have.name = r.label || have.name;
    byClient.set(r.key, have);
  }
  const serviceAccounts = clients.filter((c) => c.client_metadata?.[SERVICE_ACCOUNT_OF]);
  const topClients = [...byClient.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 10)
    .map((c) => {
      const client = clients.find((x) => x.client_id === c.clientId);
      return {
        ...c,
        name: client?.name ?? c.name ?? c.clientId,
        /** The application a service account belongs to; null for any other machine client. */
        // A service account's application, or the application whose own client this is.
        app: client?.client_metadata?.[SERVICE_ACCOUNT_OF] ?? client?.client_metadata?.app_identifier ?? null,
        deleted: !client,
      };
    });

  return {
    month,
    quota: s.m2mMonthlyQuota,
    used,
    projected: projectMonth(used, now),
    /** Tokens for Auth0's own APIs: shown for interest, never counted toward the quota. */
    internal: sum(inMonth, "m2m_internal"),
    failed: sum(inMonth, "m2m_failed"),
    tokenLifetimeDays: s.tokenLifetimeDays,
    /** The first day there are counts for; a month that began earlier is undercounted. */
    countingSince: first?.day ?? null,
    collectedAt,
    monthLogins: sum(inMonth, "login"),
    monthFailedLogins: sum(inMonth, "login_failed"),
    monthSignups: sum(inMonth, "signup"),
    daily,
    topClients,
    totals: {
      users: users.total,
      groups: groupCount?.n ?? 0,
      roles: roles.length,
      applications: apis.length,
      serviceAccounts: serviceAccounts.length,
      pendingRequests: waiting?.n ?? 0,
    },
  };
}
