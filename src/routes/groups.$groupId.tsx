import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { CalendarClock, Crown, Mail, Pencil, Trash2, UserMinus, UserPlus, UsersRound, X } from "lucide-react";
import { useEffect, useState } from "react";
import {
  Avatar,
  Badge,
  Button,
  Card,
  CheckList,
  cx,
  EmptyState,
  ErrorNote,
  ExpiryBadge,
  ExpiryInput,
  endOfDay,
  Field,
  FormDialog,
  Input,
  Page,
  PageSkeleton,
  SaveBar,
  SearchInput,
  Table,
  Td,
  timeAgo,
  toDateInput,
  useConfirm,
} from "@/components/ui";
import { type GroupDetail, type RoleSummary, type UserSummary, useAction, useGet } from "@/lib/api";
import { useCan } from "@/lib/me";
import { P } from "@/shared/permissions";

export const Route = createFileRoute("/groups/$groupId")({ component: GroupPage });

const sameSet = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

function GroupPage() {
  const { groupId } = Route.useParams();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const path = `/groups/${groupId}`;
  const { data: g, error, isLoading } = useGet<GroupDetail>(path);
  const roles = useGet<RoleSummary[]>(g?.canAssignRoles ? "/roles" : null);

  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ name: string; description: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [ending, setEnding] = useState<{ userId: string; label: string; date: string } | null>(null);
  useEffect(() => setRoleIds(g?.roles.map((r) => r.id) ?? []), [g]);

  const setOwner = useAction(
    (api, v: { userId: string; isOwner: boolean }) =>
      api(`${path}/members/${encodeURIComponent(v.userId)}`, { method: "PATCH", body: { isOwner: v.isOwner } }),
    { success: (_, v) => (v.isOwner ? "Made owner" : "Owner removed") },
  );
  const setEnd = useAction(
    (api, v: { userId: string; date: string }) =>
      api(`${path}/members/${encodeURIComponent(v.userId)}`, {
        method: "PATCH",
        body: { expiresAt: endOfDay(v.date) },
      }),
    { success: (_, v) => (v.date ? "End date set" : "End date removed") },
  );
  const revokeInvite = useAction(
    (api, email: string) => api(`${path}/invites/${encodeURIComponent(email)}`, { method: "DELETE" }),
    { success: (_, email) => `Invite for ${email} cancelled` },
  );
  const removeMember = useAction(
    (api, userId: string) => api(`${path}/members/${encodeURIComponent(userId)}`, { method: "DELETE" }),
    { success: "Member removed" },
  );
  const saveRoles = useAction((api, ids: string[]) => api(`${path}/roles`, { method: "PUT", body: { roleIds: ids } }), {
    success: "Group roles updated",
  });
  const update = useAction((api, body: { name: string; description: string }) => api(path, { method: "PATCH", body }), {
    success: "Group updated",
  });
  const remove = useAction((api) => api(path, { method: "DELETE" }), { success: "Group deleted" });

  /** The group's roles that are not among those the viewer may give. */
  const hidden = (g?.roles ?? []).filter((r) => !roles.data?.some((x) => x.id === r.id));

  if (isLoading) return <PageSkeleton />;
  if (!g)
    return (
      <Page title="Group" crumbs={[{ to: "/groups", label: "Groups" }]}>
        <ErrorNote error={error} />
      </Page>
    );

  return (
    <Page
      crumbs={[{ to: "/groups", label: "Groups" }]}
      title={g.name}
      description={g.description || undefined}
      actions={
        g.canEdit && (
          <>
            <Button
              variant="secondary"
              icon={<Pencil className="h-4 w-4" />}
              onClick={() => setEditing({ name: g.name, description: g.description })}
            >
              Edit
            </Button>
            <Button
              variant="secondary"
              className="text-red-700"
              icon={<Trash2 className="h-4 w-4" />}
              onClick={async () => {
                if (
                  await confirm({
                    title: `Delete group ${g.name}?`,
                    description: `Its ${g.members.length} member(s) lose the roles this group gives them.`,
                    confirmLabel: "Delete group",
                    danger: true,
                  })
                )
                  remove.mutate(undefined, { onSuccess: () => navigate({ to: "/groups" }) });
              }}
            >
              Delete
            </Button>
          </>
        )
      }
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card
          flush
          title={`Members · ${g.members.length}`}
          description="Owners can add and remove members and set end dates, but not change the group's roles: those are given by each application's owner."
          actions={
            g.canManageMembers && (
              <Button size="sm" icon={<UserPlus className="h-3.5 w-3.5" />} onClick={() => setAdding(true)}>
                Add member
              </Button>
            )
          }
        >
          <Table
            head={["Member", "Added", ""]}
            empty={
              <EmptyState
                icon={<UsersRound />}
                title="No members yet"
                description="Add people by email, even before they first sign in."
              />
            }
          >
            {g.members.map((m) => (
              <tr key={m.userId} className="group">
                <Td>
                  <Link to="/users/$userId" params={{ userId: m.userId }} className="flex items-center gap-3">
                    <Avatar src={m.picture} label={m.email ?? m.userId} />
                    <span className="min-w-0">
                      <span className="flex items-center gap-2 font-medium text-slate-900">
                        <span className="truncate">{m.name ?? m.email ?? m.userId}</span>
                        {m.isOwner && <Badge tone="blue">Owner</Badge>}
                        <ExpiryBadge at={m.expiresAt} />
                      </span>
                      <span className="block truncate text-xs text-slate-500">{m.email}</span>
                    </span>
                  </Link>
                </Td>
                <Td className="whitespace-nowrap text-slate-500">{timeAgo(m.addedAt)}</Td>
                <Td className="text-right">
                  {g.canManageMembers && (
                    <div className="flex justify-end gap-1 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100">
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<CalendarClock className="h-3.5 w-3.5" />}
                        onClick={() =>
                          setEnding({
                            userId: m.userId,
                            label: m.email ?? m.userId,
                            date: toDateInput(m.expiresAt),
                          })
                        }
                      >
                        End date
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Crown className="h-3.5 w-3.5" />}
                        onClick={() => setOwner.mutate({ userId: m.userId, isOwner: !m.isOwner })}
                      >
                        {m.isOwner ? "Remove owner" : "Make owner"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-red-700"
                        icon={<UserMinus className="h-3.5 w-3.5" />}
                        onClick={async () => {
                          if (
                            await confirm({
                              title: `Remove ${m.email ?? m.userId}?`,
                              description: `They lose the roles that ${g.name} gives them.`,
                              confirmLabel: "Remove",
                              danger: true,
                            })
                          )
                            removeMember.mutate(m.userId);
                        }}
                      >
                        Remove
                      </Button>
                    </div>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
          {g.invites.length > 0 && (
            <div className="border-t border-slate-100 px-5 py-4">
              <p className="mb-2 text-xs font-medium text-slate-500">
                Invited · they join when they first sign in to the portal
              </p>
              <ul className="space-y-1.5">
                {g.invites.map((i) => (
                  <li key={i.email} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="flex items-center gap-2">
                      <Mail className="h-4 w-4 text-slate-400" />
                      {i.email}
                      {i.isOwner && <Badge tone="blue">Owner</Badge>}
                      <ExpiryBadge at={i.expiresAt} />
                      <span className="text-xs text-slate-400">{timeAgo(i.createdAt)}</span>
                    </span>
                    {g.canManageMembers && (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<X className="h-3.5 w-3.5" />}
                        loading={revokeInvite.isPending && revokeInvite.variables === i.email}
                        onClick={() => revokeInvite.mutate(i.email)}
                      >
                        Cancel invite
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>

        <Card title="Roles" description="Every member gets these.">
          {g.canAssignRoles ? (
            <CheckList
              options={(roles.data ?? []).map((r) => ({
                value: r.id,
                label: r.name,
                hint: r.description,
                search: r.name,
              }))}
              value={roleIds}
              onChange={setRoleIds}
              emptyText="No roles exist yet."
            />
          ) : null}
          {g.canAssignRoles && roles.data && hidden.length > 0 && (
            // An application owner chooses among their application's roles; the rest stay as they are.
            <div className="mt-4 border-t border-slate-100 pt-4">
              <p className="mb-1.5 text-xs font-medium text-slate-500">Roles of other applications</p>
              <div className="flex flex-wrap gap-1.5">
                {hidden.map((r) => (
                  <Badge key={r.id}>{r.name}</Badge>
                ))}
              </div>
            </div>
          )}
          {g.canAssignRoles ? null : g.roles.length ? (
            <div className="flex flex-wrap gap-1.5">
              {g.roles.map((r) => (
                <Badge key={r.id}>{r.name}</Badge>
              ))}
            </div>
          ) : (
            <p className="text-sm text-slate-500">No roles.</p>
          )}
        </Card>
      </div>

      <SaveBar
        dirty={
          !sameSet(
            roleIds,
            g.roles.map((r) => r.id),
          )
        }
        saving={saveRoles.isPending}
        onSave={() => saveRoles.mutate(roleIds)}
        onDiscard={() => setRoleIds(g.roles.map((r) => r.id))}
      />

      <FormDialog
        open={ending !== null}
        onClose={() => setEnding(null)}
        title="Membership end date"
        description={ending ? `${ending.label} leaves ${g.name} after this day.` : undefined}
        submitLabel="Save"
        submitting={setEnd.isPending}
        onSubmit={() => ending && setEnd.mutate(ending, { onSuccess: () => setEnding(null) })}
      >
        {ending && (
          <Field label="Last day" hint="Leave empty for no end date.">
            <ExpiryInput value={ending.date} onChange={(date) => setEnding({ ...ending, date })} />
          </Field>
        )}
      </FormDialog>

      <AddMemberDialog
        open={adding}
        onClose={() => setAdding(false)}
        path={path}
        existing={g.members.map((m) => m.userId)}
      />

      <FormDialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title="Edit group"
        submitLabel="Save"
        submitting={update.isPending}
        onSubmit={() => editing && update.mutate(editing, { onSuccess: () => setEditing(null) })}
      >
        {editing && (
          <>
            <Field label="Name" hint="Renaming changes the groups claim members receive.">
              <Input
                value={editing.name}
                onChange={(e) =>
                  setEditing({ ...editing, name: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-") })
                }
                required
              />
            </Field>
            <Field label="Description">
              <Input
                value={editing.description}
                onChange={(e) => setEditing({ ...editing, description: e.target.value })}
              />
            </Field>
          </>
        )}
      </FormDialog>
    </Page>
  );
}

/** Admins (users:read) search the directory; owners type an email. */
function AddMemberDialog({
  open,
  onClose,
  path,
  existing,
}: {
  open: boolean;
  onClose: () => void;
  path: string;
  existing: string[];
}) {
  const can = useCan();
  const canSearch = can(P.usersRead);
  const [email, setEmail] = useState("");
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [asOwner, setAsOwner] = useState(false);
  const [end, setEnd] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 250);
    return () => clearTimeout(t);
  }, [q]);
  const results = useGet<{ users: UserSummary[] }>(
    open && canSearch && debounced.trim() ? `/users?q=${encodeURIComponent(debounced)}` : null,
  );
  const add = useAction(
    (api, body: { email: string; isOwner: boolean; expiresAt: string | null }) =>
      api<{ invited: string | null }>(`${path}/members`, { method: "POST", body }),
    {
      success: (r, v) =>
        r.invited ? `${v.email} invited: they join when they first sign in to the portal` : `${v.email} added`,
    },
  );
  const close = () => {
    setEmail("");
    setQ("");
    setAsOwner(false);
    setEnd("");
    onClose();
  };
  const typed = q.trim().toLowerCase();
  const typedIsEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed);

  return (
    <FormDialog
      open={open}
      onClose={close}
      title="Add member"
      description="Add anyone by email. People who haven't signed in yet get an invite and join on first sign-in."
      submitLabel="Add member"
      submitting={add.isPending}
      submitDisabled={!email}
      onSubmit={() => add.mutate({ email, isOwner: asOwner, expiresAt: endOfDay(end) }, { onSuccess: close })}
    >
      {canSearch ? (
        <div className="space-y-2">
          <SearchInput value={q} onChange={setQ} placeholder="Search by name, or type an email to invite" />
          <div className="max-h-56 space-y-0.5 overflow-y-auto">
            {results.data?.users.map((u) => {
              const member = existing.includes(u.userId);
              const selected = email === u.email;
              return (
                <button
                  key={u.userId}
                  type="button"
                  disabled={member || !u.email}
                  onClick={() => setEmail(u.email ?? "")}
                  className={cx(
                    "flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm disabled:opacity-50",
                    selected ? "bg-slate-900 text-white" : "hover:bg-slate-50",
                  )}
                >
                  <Avatar src={u.picture} label={u.email ?? u.userId} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{u.name ?? u.email}</span>
                    <span className={cx("block truncate text-xs", selected ? "text-slate-300" : "text-slate-500")}>
                      {u.email}
                    </span>
                  </span>
                  {member && <span className="text-xs">Already a member</span>}
                </button>
              );
            })}
            {typedIsEmail && !results.data?.users.some((u) => u.email?.toLowerCase() === typed) && (
              <button
                type="button"
                onClick={() => setEmail(typed)}
                className={cx(
                  "flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm",
                  email === typed ? "bg-slate-900 text-white" : "hover:bg-slate-50",
                )}
              >
                <Mail className="h-4 w-4" />
                <span>
                  Invite <b>{typed}</b>
                  <span className={cx("block text-xs", email === typed ? "text-slate-300" : "text-slate-500")}>
                    Hasn't signed in yet: they join on first sign-in
                  </span>
                </span>
              </button>
            )}
            {debounced && !typedIsEmail && results.data?.users.length === 0 && (
              <p className="px-2.5 py-2 text-sm text-slate-500">No one found. Type their full email to invite them.</p>
            )}
          </div>
        </div>
      ) : (
        <Field label="Email">
          <Input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="person@example.com"
            required
            autoFocus
          />
        </Field>
      )}
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          className="h-4 w-4 accent-slate-900"
          checked={asOwner}
          onChange={(e) => setAsOwner(e.target.checked)}
        />
        Make them an owner of this group
      </label>
      <Field label="End date (optional)" hint="Membership is removed after this day. Useful for contractors.">
        <ExpiryInput value={end} onChange={setEnd} />
      </Field>
    </FormDialog>
  );
}
