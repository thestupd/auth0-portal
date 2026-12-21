import { createFileRoute, Link } from "@tanstack/react-router";
import { Ban, DoorOpen, Link2, RefreshCw, Unlink, UserCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  type Activity,
  ActivityList,
  Avatar,
  Badge,
  Button,
  Card,
  CheckList,
  ErrorNote,
  ExpiryBadge,
  ExpiryInput,
  endOfDay,
  formatDate,
  Page,
  PageSkeleton,
  SaveBar,
  Table,
  Td,
  timeAgo,
  toDateInput,
  useConfirm,
} from "@/components/ui";
import { type OffboardResult, type RoleSummary, type UserDetail, useAction, useGet } from "@/lib/api";
import { Guard, hasPermission, useCan, useMe } from "@/lib/me";
import { P } from "@/shared/permissions";

export const Route = createFileRoute("/users/$userId")({
  component: () => (
    <Guard allowed={hasPermission(P.usersRead)}>
      <UserPage />
    </Guard>
  ),
});

const sameSet = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
/** roleId -> date input value ("" = no end date). */
type Ends = Record<string, string>;
const endsOf = (u: UserDetail): Ends =>
  Object.fromEntries(u.directRoles.map((r) => [r.roleId, toDateInput(r.expiresAt)]));

function UserPage() {
  const { userId } = Route.useParams();
  const can = useCan();
  const { data: me } = useMe();
  const confirm = useConfirm();
  const path = `/users/${encodeURIComponent(userId)}`;
  const { data: user, error, isLoading } = useGet<UserDetail>(path);
  const roles = useGet<RoleSummary[]>(can(P.rolesAssign) ? "/roles" : null);
  const activity = useGet<Activity[]>(`${path}/activity`);
  const [direct, setDirect] = useState<string[]>([]);
  const [ends, setEnds] = useState<Ends>({});
  useEffect(() => {
    setDirect(user?.directRoleIds ?? []);
    setEnds(user ? endsOf(user) : {});
  }, [user]);

  const saveRoles = useAction(
    (api, roleIds: string[]) =>
      api(`${path}/roles`, {
        method: "PUT",
        body: { roleIds, expires: Object.fromEntries(roleIds.map((id) => [id, endOfDay(ends[id] ?? "")])) },
      }),
    { success: "Direct roles updated" },
  );
  const offboard = useAction((api) => api<OffboardResult>(`${path}/offboard`, { method: "POST" }), {
    success: (r) =>
      `Offboarded: removed from ${r.removedGroups} group(s) and ${r.removedRoles} direct role(s), signed out`,
  });
  const activate = useAction((api, active: boolean) => api(`${path}/activation`, { method: "PUT", body: { active } }), {
    success: (_, active) => (active ? "User activated" : "User deactivated"),
  });
  const block = useAction((api, blocked: boolean) => api(path, { method: "PATCH", body: { blocked } }), {
    success: (_, blocked) => (blocked ? "User blocked" : "User unblocked"),
  });
  const sync = useAction((api) => api(`${path}/sync`, { method: "POST" }), { success: "Synced to Auth0" });
  const link = useAction((api, other: string) => api(`${path}/link`, { method: "POST", body: { userId: other } }), {
    success: "Accounts linked",
  });
  const unlink = useAction(
    (api, i: { provider: string; providerUserId: string }) =>
      api(`${path}/identities/${encodeURIComponent(i.provider)}/${encodeURIComponent(i.providerUserId)}`, {
        method: "DELETE",
      }),
    { success: "Sign-in method unlinked" },
  );

  if (isLoading) return <PageSkeleton />;
  if (!user)
    return (
      <Page title="User" crumbs={[{ to: "/users", label: "Users" }]}>
        <ErrorNote error={error} />
      </Page>
    );

  const label = user.name ?? user.email ?? user.userId;
  const roleName = (id: string) => roles.data?.find((r) => r.id === id)?.name ?? id;
  const savedEnds = endsOf(user);
  const endsDirty = direct.some((id) => (ends[id] ?? "") !== (savedEnds[id] ?? ""));
  const byApp = Object.entries(
    user.permissions.reduce<Record<string, string[]>>((acc, p) => {
      acc[p.app] = [...(acc[p.app] ?? []), p.value];
      return acc;
    }, {}),
  );

  return (
    <Page
      crumbs={[{ to: "/users", label: "Users" }]}
      title={
        <span className="flex items-center gap-3">
          <Avatar src={user.picture} label={label} />
          {label}
          {user.activation === "pending" && <Badge tone="amber">Waiting for approval</Badge>}
          {user.activation === "deactivated" && <Badge>Deactivated</Badge>}
          {user.blocked && <Badge tone="red">Blocked</Badge>}
        </span>
      }
      description={user.email ?? undefined}
      actions={
        <>
          {can(P.rolesAssign) && (
            <Button
              variant="secondary"
              icon={<RefreshCw className="h-4 w-4" />}
              loading={sync.isPending}
              onClick={() => sync.mutate()}
              title="Re-apply this user's roles and groups to Auth0"
            >
              Sync
            </Button>
          )}
          {can(P.usersWrite) && user.activation !== "active" && (
            <Button
              icon={<UserCheck className="h-4 w-4" />}
              loading={activate.isPending}
              onClick={() => activate.mutate(true)}
            >
              {user.activation === "pending" ? "Approve" : "Activate"}
            </Button>
          )}
          {can(P.usersWrite) && user.activation === "active" && me?.selfService.activation && (
            <Button
              variant="secondary"
              loading={activate.isPending}
              onClick={async () => {
                if (
                  await confirm({
                    title: `Deactivate ${label}?`,
                    description:
                      "They won't be able to sign in to any application until activated again. Their groups and roles stay.",
                    confirmLabel: "Deactivate",
                    danger: true,
                  })
                )
                  activate.mutate(false);
              }}
            >
              Deactivate
            </Button>
          )}
          {can(P.usersWrite) &&
            (user.blocked ? (
              <Button
                variant="secondary"
                icon={<UserCheck className="h-4 w-4" />}
                loading={block.isPending}
                onClick={() => block.mutate(false)}
              >
                Unblock
              </Button>
            ) : (
              <Button
                variant="secondary"
                className="text-red-700"
                icon={<Ban className="h-4 w-4" />}
                loading={block.isPending}
                onClick={async () => {
                  if (
                    await confirm({
                      title: `Block ${label}?`,
                      description: "They won't be able to sign in to any application until unblocked.",
                      confirmLabel: "Block user",
                      danger: true,
                    })
                  )
                    block.mutate(true);
                }}
              >
                Block
              </Button>
            ))}
          {can(P.usersWrite) && can(P.rolesAssign) && (
            <Button
              variant="danger"
              icon={<DoorOpen className="h-4 w-4" />}
              loading={offboard.isPending}
              onClick={async () => {
                if (
                  await confirm({
                    title: `Offboard ${label}?`,
                    description: (
                      <>
                        This removes them from all {user.groups.length} group(s) and {user.directRoleIds.length} direct
                        role(s), cancels pending invites, blocks the account and{" "}
                        <b>signs them out of every application now</b>. Use it when someone leaves.
                      </>
                    ),
                    confirmLabel: "Offboard",
                    danger: true,
                  })
                )
                  offboard.mutate(undefined, {
                    onSuccess: (r) => {
                      if (r.problems.length) toast.warning(`Some steps failed: ${r.problems.join("; ")}`);
                    },
                  });
              }}
            >
              Offboard
            </Button>
          )}
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-4">
        <Stat label="Groups" value={user.groups.length} />
        <Stat label="Roles" value={user.roles.length} />
        <Stat label="Can open" value={user.apps.length ? user.apps.join(", ") : "—"} />
        <Stat label="Last sign-in" value={timeAgo(user.lastLogin)} title={formatDate(user.lastLogin)} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Groups" description="Roles from these groups apply automatically.">
          {user.groups.length ? (
            <ul className="divide-y divide-slate-100 text-sm">
              {user.groups.map((g) => (
                <li key={g.id} className="flex items-center justify-between py-2 first:pt-0 last:pb-0">
                  <Link to="/groups/$groupId" params={{ groupId: g.id }} className="font-medium hover:underline">
                    {g.name}
                  </Link>
                  <span className="flex gap-1.5">
                    <ExpiryBadge at={g.expiresAt} />
                    {g.isOwner && <Badge tone="blue">Owner</Badge>}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">Not in any group.</p>
          )}
        </Card>

        <Card title="Direct roles" description="For one-off exceptions. Prefer groups.">
          {can(P.rolesAssign) ? (
            <CheckList
              options={(roles.data ?? []).map((r) => ({
                value: r.id,
                label: r.name,
                hint: r.description,
                search: r.name,
              }))}
              value={direct}
              onChange={setDirect}
              emptyText="No roles exist yet."
            />
          ) : null}
          {can(P.rolesAssign) && direct.length > 0 && (
            <div className="mt-4 space-y-2 border-t border-slate-100 pt-4">
              <p className="text-xs font-medium text-slate-500">
                End dates (optional): access is removed after this day
              </p>
              {direct.map((id) => (
                <div key={id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <label htmlFor={`end-${id}`} className="font-medium text-slate-700">
                    {roleName(id)}
                  </label>
                  <ExpiryInput
                    id={`end-${id}`}
                    value={ends[id] ?? ""}
                    onChange={(v) => setEnds({ ...ends, [id]: v })}
                  />
                </div>
              ))}
            </div>
          )}
          {!can(P.rolesAssign) && (
            <p className="text-sm text-slate-500">
              {user.roles
                .filter((r) => r.direct)
                .map((r) => r.name)
                .join(", ") || "None"}
            </p>
          )}
        </Card>
      </div>

      <Card title="Effective roles" flush>
        <Table head={["Role", "Granted by"]} empty={<p className="px-5 py-6 text-sm text-slate-500">No roles.</p>}>
          {user.roles.map((r) => (
            <tr key={r.id}>
              <Td>
                <Link to="/roles/$roleId" params={{ roleId: r.id }} className="font-medium hover:underline">
                  {r.name}
                </Link>
              </Td>
              <Td>
                <div className="flex flex-wrap gap-1">
                  {r.direct && <Badge tone="amber">Direct</Badge>}
                  {r.viaGroups.map((g) => (
                    <Badge key={g}>{g}</Badge>
                  ))}
                </div>
              </Td>
            </tr>
          ))}
        </Table>
      </Card>

      <Card title="Effective permissions">
        {byApp.length ? (
          <div className="space-y-4">
            {byApp.map(([app, values]) => (
              <div key={app}>
                <p className="mb-1.5 font-mono text-xs text-slate-500">{app}</p>
                <div className="flex flex-wrap gap-1.5">
                  {values.map((v) => (
                    <Badge key={v} tone={v === "access" ? "green" : "slate"}>
                      {v}
                    </Badge>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-slate-500">No permissions.</p>
        )}
      </Card>

      <Card title="Recent sign-ins" description="From Auth0's logs: sign-ins, failures and access denials." flush>
        <ErrorNote error={activity.error} />
        <ActivityList items={activity.data} loading={activity.isLoading} show="app" />
      </Card>

      <Card
        title="Account and sign-in methods"
        description="One person, one account: sign-in methods with the same verified email are linked automatically on first use."
      >
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">
          <dt className="text-slate-500">User ID</dt>
          <dd className="font-mono text-xs">{user.userId}</dd>
          <dt className="text-slate-500">Email</dt>
          <dd className="flex items-center gap-2">
            {user.email ?? "—"}
            {user.email && (
              <Badge tone={user.emailVerified ? "green" : "amber"}>
                {user.emailVerified ? "verified" : "not verified"}
              </Badge>
            )}
          </dd>
          <dt className="text-slate-500">Created</dt>
          <dd>{formatDate(user.createdAt)}</dd>
        </dl>

        <h3 className="mt-5 mb-2 text-sm font-medium text-slate-900">Signs in with</h3>
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {user.identities.map((i) => (
            <li key={`${i.provider}|${i.providerUserId}`} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="font-medium text-slate-900">{i.connection}</span>
              {i.primary ? <Badge>own</Badge> : <Badge tone="blue">linked</Badge>}
              <span className="truncate text-slate-500">{i.email}</span>
              {!i.primary && can(P.usersWrite) && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="ml-auto"
                  icon={<Unlink className="h-3.5 w-3.5" />}
                  loading={unlink.isPending}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: `Unlink ${i.connection}?`,
                        description:
                          "It becomes a separate account with no groups or roles. Signing in with it will no longer open this account. If its email is verified, it is linked back automatically the next time it is used, unless you link it elsewhere.",
                        confirmLabel: "Unlink",
                        danger: true,
                      })
                    )
                      unlink.mutate({ provider: i.provider, providerUserId: i.providerUserId });
                  }}
                >
                  Unlink
                </Button>
              )}
            </li>
          ))}
        </ul>

        {user.sameEmail.length > 0 && (
          <>
            <h3 className="mt-5 mb-1 text-sm font-medium text-slate-900">Other accounts with this email</h3>
            <p className="mb-2 text-xs text-slate-500">
              Separate Auth0 accounts for the same address. Linking moves their groups and direct roles here and makes
              their sign-in method open this account.
            </p>
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {user.sameEmail.map((o) => (
                <li key={o.userId} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
                  <Link
                    to="/users/$userId"
                    params={{ userId: o.userId }}
                    className="font-medium text-slate-900 hover:underline"
                  >
                    {o.connection ?? o.userId}
                  </Link>
                  <Badge tone={o.emailVerified ? "green" : "amber"}>
                    {o.emailVerified ? "verified" : "not verified"}
                  </Badge>
                  {o.blocked && <Badge tone="red">blocked</Badge>}
                  <span className="text-slate-500">
                    created {formatDate(o.createdAt)} · last sign-in {timeAgo(o.lastLogin)}
                  </span>
                  {can(P.usersWrite) && can(P.rolesAssign) && (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="ml-auto"
                      icon={<Link2 className="h-3.5 w-3.5" />}
                      loading={link.isPending}
                      disabled={o.linkedMethods > 1 || !o.emailVerified || !user.emailVerified}
                      title={
                        !o.emailVerified || !user.emailVerified
                          ? "Both accounts must have verified the email before they can be linked"
                          : o.linkedMethods > 1
                            ? "That account has its own linked methods; unlink them first"
                            : undefined
                      }
                      onClick={async () => {
                        if (
                          await confirm({
                            title: `Link ${o.connection ?? "this account"} into ${label}?`,
                            description:
                              "The other account stops existing on its own: its sign-in method opens this account, and its groups and direct roles move here.",
                            confirmLabel: "Link accounts",
                          })
                        )
                          link.mutate(o.userId);
                      }}
                    >
                      Link here
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>

      <SaveBar
        dirty={!sameSet(direct, user.directRoleIds) || endsDirty}
        saving={saveRoles.isPending}
        onSave={() => saveRoles.mutate(direct)}
        onDiscard={() => {
          setDirect(user.directRoleIds);
          setEnds(savedEnds);
        }}
      />
    </Page>
  );
}

function Stat({ label, value, title }: { label: string; value: string | number; title?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs" title={title}>
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className="mt-1 truncate text-lg font-semibold text-slate-900">{value}</p>
    </div>
  );
}
