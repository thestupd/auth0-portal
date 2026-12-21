import { createFileRoute, Link } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Badge, Button, Card, cx, ErrorNote, Page, PageSkeleton, Table, Td, timeAgo } from "@/components/ui";
import { type Dashboard as Data, useAction, useGet } from "@/lib/api";
import { Guard, hasPermission, useCan } from "@/lib/me";
import { P } from "@/shared/permissions";

export const Route = createFileRoute("/dashboard")({
  component: () => (
    <Guard allowed={hasPermission(P.auditRead)}>
      <Dashboard />
    </Guard>
  ),
});

const n = (v: number) => v.toLocaleString("en");
const shortDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" });

function Dashboard() {
  const can = useCan();
  const { data, error, isLoading } = useGet<Data>("/dashboard");
  const refresh = useAction((api) => api<{ read: number }>("/dashboard/refresh", { method: "POST" }), {
    success: (r) => (r.read ? `${n(r.read)} new log events counted` : "Nothing new since the last count"),
  });

  if (isLoading) return <PageSkeleton />;
  if (!data)
    return (
      <Page title="Dashboard">
        <ErrorNote error={error} />
      </Page>
    );

  const share = data.used / data.quota;
  const heading = data.projected > data.quota && share < 1;
  // Status is said in words and an icon-free badge next to the number, never by color alone.
  const status =
    share >= 1
      ? { tone: "red" as const, text: "Quota used up: Auth0 refuses new machine tokens" }
      : share >= 0.8
        ? { tone: "amber" as const, text: "Close to the quota" }
        : heading
          ? { tone: "amber" as const, text: "On course to pass the quota this month" }
          : { tone: "green" as const, text: "Within the quota" };
  const monthName = new Date(`${data.month}-01T00:00:00Z`).toLocaleDateString("en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  const partial = data.countingSince && data.countingSince > `${data.month}-01`;

  return (
    <Page
      title="Dashboard"
      description="What this site uses at Auth0, counted from its logs every hour. Days are in UTC."
      actions={
        <Button
          variant="secondary"
          icon={<RefreshCw className="h-4 w-4" />}
          loading={refresh.isPending}
          onClick={() => refresh.mutate()}
          title="Read Auth0's logs now"
        >
          Count now
        </Button>
      }
    >
      <div className="space-y-6">
        <Card
          title={`Machine tokens · ${monthName}`}
          description="Tokens applications and service accounts got as themselves, no one signed in. Auth0 counts these toward the monthly quota; signing in does not."
        >
          <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
            <div>
              <p className="text-4xl font-semibold tracking-tight text-slate-900 tabular-nums">
                {n(data.used)}
                <span className="ml-2 text-base font-normal text-slate-500">of {n(data.quota)}</span>
              </p>
              <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-600">
                <Badge tone={status.tone}>{status.text}</Badge>
                <span>
                  {Math.round(share * 100)}% used · about {n(data.projected)} by the end of the month at this rate
                </span>
              </p>
            </div>
            <dl className="flex gap-8 text-sm">
              <Fact
                label="Token lifetime"
                value={`${data.tokenLifetimeDays} ${data.tokenLifetimeDays === 1 ? "day" : "days"}`}
              />
              <Fact label="Refused requests" value={n(data.failed)} />
              <Fact label="For Auth0's own APIs" value={n(data.internal)} hint="not counted" />
            </dl>
          </div>
          <div
            className="mt-5 h-2 overflow-hidden rounded-full bg-slate-100"
            role="img"
            aria-label={`${n(data.used)} of ${n(data.quota)} machine tokens used this month`}
          >
            <div className="h-full rounded-full bg-slate-900" style={{ width: `${Math.min(100, share * 100)}%` }} />
          </div>
          <p className="mt-3 text-xs text-slate-500">
            {partial
              ? `Counting began on ${shortDay(data.countingSince as string)}, so this month is undercounted. `
              : !data.countingSince
                ? "Nothing counted yet: the first count runs within the hour, or use Count now. "
                : ""}
            {data.collectedAt && `Last counted ${timeAgo(data.collectedAt)}. `}
            {can(P.settingsWrite) && (
              <Link to="/settings" className="underline">
                Change the quota or the token lifetime
              </Link>
            )}
          </p>
        </Card>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card title="Machine tokens per day" description="Last 30 days.">
            <Bars rows={data.daily.map((d) => ({ day: d.day, value: d.m2m }))} unit="tokens" />
          </Card>
          <Card
            title="Sign-ins per day"
            description={`Last 30 days. This month: ${n(data.monthLogins)} sign-ins, ${n(data.monthFailedLogins)} failed, ${n(data.monthSignups)} new accounts.`}
          >
            <Bars rows={data.daily.map((d) => ({ day: d.day, value: d.logins }))} unit="sign-ins" />
          </Card>
        </div>

        <Card
          title="Who used the machine tokens"
          description="This month, most first. A caller that asks for a token on every run uses far more than one that keeps it until it runs out."
          flush
        >
          <Table
            head={["Client", "Application", "Tokens", "Share of quota"]}
            empty={
              <p className="px-5 py-8 text-center text-sm text-slate-500">No machine tokens counted this month.</p>
            }
          >
            {data.topClients.map((c) => (
              <tr key={c.clientId}>
                <Td>
                  <span className="block font-medium text-slate-900">
                    {c.name} {c.deleted && <Badge>deleted</Badge>}
                  </span>
                  <span className="block font-mono text-xs text-slate-500">{c.clientId}</span>
                </Td>
                <Td>
                  {c.app ? (
                    <Link
                      to="/applications/$appKey"
                      params={{ appKey: c.app }}
                      className="font-mono text-xs hover:underline"
                    >
                      {c.app}
                    </Link>
                  ) : (
                    <span className="text-slate-400">Not made by the portal</span>
                  )}
                </Td>
                <Td className="tabular-nums">{n(c.count)}</Td>
                <Td className="text-slate-600 tabular-nums">{Math.round((c.count / data.quota) * 100)}%</Td>
              </tr>
            ))}
          </Table>
        </Card>

        <Card title="This site">
          <dl className="grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-3 lg:grid-cols-6">
            <Fact label="Users" value={n(data.totals.users)} />
            <Fact label="Groups" value={n(data.totals.groups)} />
            <Fact label="Roles" value={n(data.totals.roles)} />
            <Fact label="Applications" value={n(data.totals.applications)} />
            <Fact label="Service accounts" value={n(data.totals.serviceAccounts)} />
            <Fact label="Requests waiting" value={n(data.totals.pendingRequests)} />
          </dl>
        </Card>
      </div>
    </Page>
  );
}

const Fact = ({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) => (
  <div>
    <dt className="text-xs text-slate-500">{label}</dt>
    <dd className="mt-0.5 text-lg font-semibold text-slate-900 tabular-nums">
      {value}
      {hint && <span className="ml-1.5 text-xs font-normal text-slate-500">{hint}</span>}
    </dd>
  </div>
);

/**
 * One count per day as thin bars on one axis from zero. Hovering or focusing a bar reads out its
 * day and value above the plot; the same numbers are in the table under "Show as table".
 */
function Bars({ rows, unit }: { rows: { day: string; value: number }[]; unit: string }) {
  const [at, setAt] = useState<number | null>(null);
  const max = Math.max(1, ...rows.map((r) => r.value));
  const total = rows.reduce((sum, r) => sum + r.value, 0);
  const shown = at === null ? null : rows[at];
  return (
    <div>
      <p className="mb-3 h-5 text-sm text-slate-600 tabular-nums" aria-live="polite">
        {shown ? (
          <>
            <span className="font-medium text-slate-900">{n(shown.value)}</span> {unit} on {shortDay(shown.day)}
          </>
        ) : (
          <>
            <span className="font-medium text-slate-900">{n(total)}</span> {unit} in 30 days · most in a day {n(max)}
          </>
        )}
      </p>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: clears the read-out when the pointer leaves the plot */}
      <div className="flex h-36 items-end gap-0.5 border-b border-slate-200" onMouseLeave={() => setAt(null)}>
        {rows.map((r, i) => (
          <button
            key={r.day}
            type="button"
            aria-label={`${shortDay(r.day)}: ${n(r.value)} ${unit}`}
            className="group flex h-full min-w-0 flex-1 items-end focus:outline-none"
            onMouseEnter={() => setAt(i)}
            onFocus={() => setAt(i)}
            onBlur={() => setAt(null)}
          >
            <span
              className={cx(
                "block w-full rounded-t-[4px] group-focus-visible:ring-2 group-focus-visible:ring-slate-400",
                at === i ? "bg-slate-900" : at === null ? "bg-slate-700" : "bg-slate-300",
              )}
              style={{ height: r.value ? `${Math.max(2, (r.value / max) * 100)}%` : "0" }}
            />
          </button>
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-xs text-slate-500">
        <span>{shortDay(rows[0]?.day ?? "")}</span>
        <span>{shortDay(rows[rows.length - 1]?.day ?? "")}</span>
      </div>
      <details className="mt-3 text-xs text-slate-600">
        <summary className="cursor-pointer text-slate-500">Show as table</summary>
        <table className="mt-2 w-full tabular-nums">
          <tbody>
            {rows
              .filter((r) => r.value > 0)
              .map((r) => (
                <tr key={r.day} className="border-t border-slate-100">
                  <td className="py-1">{shortDay(r.day)}</td>
                  <td className="py-1 text-right">{n(r.value)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
