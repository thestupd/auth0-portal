import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, RefreshCw, ScrollText, ShieldAlert } from "lucide-react";
import { useState } from "react";
import {
  Badge,
  Button,
  Card,
  cx,
  EmptyState,
  ErrorNote,
  formatDate,
  Page,
  Table,
  Td,
  timeAgo,
  useConfirm,
} from "@/components/ui";
import { type AuditEntry, type SyncResult, useAction, useGet } from "@/lib/api";
import { Guard, hasPermission, useCan } from "@/lib/me";
import { P } from "@/shared/permissions";

export const Route = createFileRoute("/audit")({
  component: () => (
    <Guard allowed={hasPermission(P.auditRead)}>
      <Audit />
    </Guard>
  ),
});

const FILTERS = [
  { value: "", label: "All" },
  { value: "user", label: "Users" },
  { value: "group", label: "Groups" },
  { value: "role", label: "Roles" },
  { value: "application", label: "Applications" },
  { value: "system", label: "Sync and expiry" },
];

/**
 * Status of the daily drift sync: when it last ran, what it found, and a button to
 * run it now. Drift means Auth0 differed from the portal (roles edited in the Auth0
 * dashboard, or an earlier sync that failed part-way).
 */
function SyncCard() {
  const can = useCan();
  const confirm = useConfirm();
  const { data: last, isLoading } = useGet<SyncResult | null>("/sync");
  const run = useAction((api, force: boolean) => api<SyncResult>("/sync", { method: "POST", body: { force } }), {
    success: (r) =>
      !r.applied
        ? "Sync stopped by the safety check"
        : r.drift.length
          ? `Fixed ${r.drift.length} user(s) out of ${r.checked}`
          : `All ${r.checked} users already match`,
  });
  const result = run.data ?? last;
  return (
    <Card
      title="Auth0 sync"
      description="Runs every night: re-applies the portal's groups and roles to Auth0 and fixes anything that drifted. Expired access is removed every hour."
      actions={
        can(P.rolesAssign) && (
          <Button
            size="sm"
            variant="secondary"
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            loading={run.isPending}
            onClick={() => run.mutate(false)}
          >
            Run now
          </Button>
        )
      }
    >
      {isLoading ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : !result ? (
        <p className="text-sm text-slate-500">Hasn't run yet.</p>
      ) : (
        <div className="space-y-3 text-sm">
          <p className="flex flex-wrap items-center gap-2">
            {result.applied ? (
              <Badge tone={result.failed.length ? "amber" : "green"}>
                {result.failed.length ? "Finished with errors" : "OK"}
              </Badge>
            ) : (
              <Badge tone="red">Stopped</Badge>
            )}
            <span className="text-slate-600">
              <span title={formatDate(result.at)}>{timeAgo(result.at)}</span>
              {result.actor && ` by ${result.actor}`} · checked {result.checked} user(s), {result.drift.length}{" "}
              {result.applied ? "fixed" : "would change"}
              {result.failed.length > 0 && `, ${result.failed.length} failed`}
            </span>
          </p>
          {!result.applied && result.blockedReason && (
            <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg bg-red-50 p-3 text-red-800">
              <span className="flex gap-2">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                {result.blockedReason}
              </span>
              {can(P.rolesAssign) && !result.blockedReason.includes("no memberships") && (
                <Button
                  size="sm"
                  variant="danger"
                  loading={run.isPending}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: "Apply the sync anyway?",
                        description: `${result.drift.length} user(s) will be changed in Auth0, and some will lose access. Check the list first.`,
                        confirmLabel: "Apply",
                        danger: true,
                      })
                    )
                      run.mutate(true);
                  }}
                >
                  Apply anyway
                </Button>
              )}
            </div>
          )}
          {result.drift.length > 0 && (
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {result.drift.slice(0, 20).map((d) => (
                <li key={d.userId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <Link to="/users/$userId" params={{ userId: d.userId }} className="font-medium hover:underline">
                    {d.email ?? d.userId}
                  </Link>
                  <span className="flex flex-wrap gap-1">
                    {d.add.length > 0 && <Badge tone="green">+{d.add.length} role(s)</Badge>}
                    {d.remove.length > 0 && <Badge tone="red">−{d.remove.length} role(s)</Badge>}
                    {d.losesApps.map((a) => (
                      <Badge key={a} tone="red">
                        loses {a}
                      </Badge>
                    ))}
                    {!d.add.length && !d.remove.length && !d.losesApps.length && <Badge>groups/apps claim</Badge>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {result.failed.length > 0 && (
            <ul className="space-y-1 text-xs text-red-700">
              {result.failed.slice(0, 10).map((f) => (
                <li key={f.userId}>
                  {f.userId}: {f.error}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}

/** Links an audit target to its page when it still has one. */
function Target({ e }: { e: AuditEntry }) {
  const text = <span className="font-mono text-xs">{e.targetId}</span>;
  if (e.action.endsWith(".delete")) return text;
  if (e.targetType === "user")
    return (
      <Link to="/users/$userId" params={{ userId: e.targetId }} className="hover:underline">
        {text}
      </Link>
    );
  if (e.targetType === "group")
    return (
      <Link to="/groups/$groupId" params={{ groupId: e.targetId }} className="hover:underline">
        {text}
      </Link>
    );
  if (e.targetType === "role")
    return (
      <Link to="/roles/$roleId" params={{ roleId: e.targetId }} className="hover:underline">
        {text}
      </Link>
    );
  if (e.targetType === "application")
    return (
      <Link to="/applications/$appKey" params={{ appKey: e.targetId }} className="hover:underline">
        {text}
      </Link>
    );
  return text;
}

function Audit() {
  const [page, setPage] = useState(0);
  const [type, setType] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const { data, error, isLoading } = useGet<{ entries: AuditEntry[]; hasMore: boolean }>(
    `/audit?page=${page}${type ? `&targetType=${type}` : ""}`,
  );

  return (
    <Page title="Audit log" description="Every change made through the portal or by the scheduled job, newest first.">
      <SyncCard />
      <Card flush>
        <div className="flex flex-wrap gap-1 border-b border-slate-100 px-5 py-3">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              onClick={() => {
                setType(f.value);
                setPage(0);
              }}
              className={cx(
                "rounded-lg px-3 py-1.5 text-sm",
                type === f.value ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100",
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        <ErrorNote error={error} />
        <Table
          head={["When", "Who", "Action", "Target", ""]}
          loading={isLoading}
          empty={<EmptyState icon={<ScrollText />} title="No changes recorded yet" />}
        >
          {data?.entries.flatMap((e) => [
            <tr key={e.id} className="hover:bg-slate-50/60">
              <Td className="whitespace-nowrap text-slate-500">
                <span title={formatDate(e.at)}>{timeAgo(e.at)}</span>
              </Td>
              <Td className="max-w-48 truncate">{e.actor}</Td>
              <Td>
                <Badge tone={e.action.endsWith(".delete") || e.action.includes("remove") ? "red" : "slate"}>
                  {e.action}
                </Badge>
              </Td>
              <Td>
                <span className="mr-1.5 text-xs text-slate-500">{e.targetType}</span>
                <Target e={e} />
              </Td>
              <Td className="text-right">
                {e.detail && (
                  <Button size="sm" variant="ghost" onClick={() => setOpen(open === e.id ? null : e.id)}>
                    {open === e.id ? "Hide" : "Details"}
                  </Button>
                )}
              </Td>
            </tr>,
            open === e.id && (
              <tr key={`${e.id}-detail`}>
                <td colSpan={5} className="bg-slate-50 px-5 py-3">
                  <pre className="overflow-x-auto font-mono text-xs text-slate-700">
                    {JSON.stringify(e.detail, null, 2)}
                  </pre>
                </td>
              </tr>
            ),
          ])}
        </Table>
        {(page > 0 || data?.hasMore) && (
          <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3">
            <Button
              size="sm"
              variant="secondary"
              icon={<ChevronLeft className="h-4 w-4" />}
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            >
              Newer
            </Button>
            <Button size="sm" variant="secondary" disabled={!data?.hasMore} onClick={() => setPage(page + 1)}>
              Older <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        )}
      </Card>
    </Page>
  );
}
