import { useAuth0 } from "@auth0/auth0-react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowUpRight, LayoutGrid, ShieldCheck } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorNote, ExpiryBadge, Page, PageSkeleton } from "@/components/ui";
import { useAction } from "@/lib/api";
import { useMe } from "@/lib/me";

export const Route = createFileRoute("/")({ component: MyApps });

function MyApps() {
  const { data: me, isLoading, error } = useMe();
  const { getAccessTokenSilently } = useAuth0();
  // After claiming, fetch a fresh token so it carries the new portal permissions.
  const claim = useAction(
    async (api) => {
      await api("/me/claim-admin", { method: "POST" });
      await getAccessTokenSilently({ cacheMode: "off" });
    },
    { success: "You are now an IAM administrator" },
  );

  if (isLoading) return <PageSkeleton />;
  if (!me)
    return (
      <Page title="My apps">
        <ErrorNote error={error} />
      </Page>
    );

  const firstName = (me.name ?? me.email ?? "").split(/[ @]/)[0];

  return (
    <Page
      title={`Welcome${firstName ? `, ${firstName}` : ""}`}
      description="Applications you can open with your account."
    >
      {me.canClaimAdmin && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-blue-200 bg-blue-50 px-5 py-4">
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-0.5 h-5 w-5 text-blue-700" />
            <div>
              <p className="text-sm font-medium text-blue-900">Finish setting up the portal</p>
              <p className="text-sm text-blue-800">No administrator exists yet. You're configured as the first one.</p>
            </div>
          </div>
          <Button loading={claim.isPending} onClick={() => claim.mutate()}>
            Become administrator
          </Button>
        </div>
      )}

      {me.launchable.length ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {me.launchable.map((a) => (
            <a
              key={a.key}
              href={a.launchUrl}
              target="_blank"
              rel="noreferrer"
              className="group flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs transition hover:border-slate-300 hover:shadow-sm"
            >
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-sm font-semibold text-white">
                {a.name.slice(0, 1).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-slate-900">{a.name}</div>
                <div className="truncate text-xs text-slate-500">{a.description || new URL(a.launchUrl).host}</div>
              </div>
              <ArrowUpRight className="h-4 w-4 text-slate-400 transition group-hover:text-slate-900" />
            </a>
          ))}
        </div>
      ) : (
        <Card>
          <EmptyState
            icon={<LayoutGrid />}
            title="No applications yet"
            description="You'll see applications here once you're added to a group that can open them. Ask an administrator or a group owner."
          />
        </Card>
      )}

      <div className="grid gap-6 md:grid-cols-2">
        <Card title="My groups">
          {me.groups.length ? (
            <ul className="divide-y divide-slate-100 text-sm">
              {me.groups.map((g) => (
                <li key={g.id} className="flex items-center justify-between py-2 first:pt-0 last:pb-0">
                  {g.isOwner ? (
                    <Link to="/groups/$groupId" params={{ groupId: g.id }} className="font-medium hover:underline">
                      {g.name}
                    </Link>
                  ) : (
                    <span>{g.name}</span>
                  )}
                  <span className="flex gap-1.5">
                    <ExpiryBadge at={g.expiresAt} />
                    {g.isOwner && <Badge tone="blue">Owner</Badge>}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">You're not in any group.</p>
          )}
        </Card>
        <Card title="My roles">
          {me.roles.length ? (
            <ul className="divide-y divide-slate-100 text-sm">
              {me.roles.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                  <span>{r.name}</span>
                  <span className="text-xs text-slate-500">
                    {r.direct ? "Direct" : `via ${r.viaGroups.join(", ")}`}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">You have no roles.</p>
          )}
        </Card>
      </div>
    </Page>
  );
}
