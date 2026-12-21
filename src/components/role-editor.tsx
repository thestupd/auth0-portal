import { Link, useNavigate } from "@tanstack/react-router";
import { Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import {
  Badge,
  Button,
  Card,
  CheckList,
  type Crumb,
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
  Select,
  useConfirm,
} from "@/components/ui";
import { type Application, type RoleDetail, useAction, useGet } from "@/lib/api";
import { useCan } from "@/lib/me";
import { P, PORTAL_APP } from "@/shared/permissions";

type Catalog = { key: string; name: string; permissions: { value: string; description?: string }[] }[];
const id = (app: string, value: string) => `${app} ${value}`;
const sameSet = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/**
 * A role's page: its permissions and who holds it. Used for any role under Roles (`appKey` unset,
 * the portal's roles:* permissions apply) and for an application's own role under that application
 * (`appKey` set: applications:write or the application's owner). The API says what the viewer may do.
 */
export function RoleEditor({ roleId, appKey }: { roleId: string; appKey?: string }) {
  const can = useCan();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const path = appKey
    ? `/applications/${appKey}/roles/${encodeURIComponent(roleId)}`
    : `/roles/${encodeURIComponent(roleId)}`;
  const back = () =>
    appKey ? navigate({ to: "/applications/$appKey", params: { appKey } }) : navigate({ to: "/roles" });
  const crumbs: Crumb[] = appKey
    ? [
        { to: "/applications", label: "Applications" },
        { to: "/applications/$appKey", label: appKey, params: { appKey } },
      ]
    : [{ to: "/roles", label: "Roles" }];
  const { data: role, error, isLoading } = useGet<RoleDetail>(path);
  // Under an application the choice is that application's permissions; under Roles, every application's.
  const everyApp = useGet<Catalog>(appKey ? null : "/roles/catalog");
  const oneApp = useGet<Application>(appKey ? `/applications/${appKey}` : null);
  const catalog = {
    data: appKey ? (oneApp.data ? [oneApp.data] : undefined) : everyApp.data,
    error: appKey ? oneApp.error : everyApp.error,
    isLoading: appKey ? oneApp.isLoading : everyApp.isLoading,
  };
  const [give, setGive] = useState<"group" | "user" | null>(null);
  const [target, setTarget] = useState({ groupId: "", email: "", end: "" });
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [editing, setEditing] = useState<{ name: string; description: string; app: string } | null>(null);
  const saved = role?.permissions.map((p) => id(p.app, p.value)) ?? [];
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the role reloads
  useEffect(() => setSelected(saved), [role]);

  const save = useAction((api, body: object) => api(path, { method: "PATCH", body }), { success: "Role saved" });
  const remove = useAction((api) => api(path, { method: "DELETE" }), { success: "Role deleted" });
  const groupNames = useGet<{ id: string; name: string }[]>(
    give === "group" ? (appKey ? `/applications/${appKey}/assignable-groups` : "/groups/names") : null,
  );
  const giveGroup = useAction(
    (api, groupId: string) => api(`${path}/assignments`, { method: "POST", body: { groupId } }),
    { success: "Role given to the group" },
  );
  const takeGroup = useAction(
    (api, groupId: string) => api(`${path}/assignments?groupId=${encodeURIComponent(groupId)}`, { method: "DELETE" }),
    { success: "Role taken from the group" },
  );
  const giveUser = useAction(
    (api, v: { email: string; expiresAt: string | null }) => api(`${path}/assignments`, { method: "POST", body: v }),
    { success: (_, v) => `Role given to ${v.email}` },
  );
  const takeUser = useAction(
    (api, userId: string) => api(`${path}/assignments?userId=${encodeURIComponent(userId)}`, { method: "DELETE" }),
    { success: "Role taken from the user" },
  );

  if (isLoading) return <PageSkeleton />;
  if (!role)
    return (
      <Page title="Role" crumbs={crumbs}>
        <ErrorNote error={error} />
      </Page>
    );
  const editable = role.canEdit;
  const holders = role.groups.length + role.directUsers.length;
  const needle = filter.trim().toLowerCase();
  // An application's role holds that application's permissions only; a combination role any.
  const all = (catalog.data ?? []).filter((a) => !role.app || a.key === role.app);
  const closeGive = () => {
    setGive(null);
    setTarget({ groupId: "", email: "", end: "" });
  };
  const apps = all.filter(
    (a) =>
      !needle || `${a.name} ${a.key} ${a.permissions.map((p) => p.value).join(" ")}`.toLowerCase().includes(needle),
  );

  return (
    <Page
      crumbs={crumbs}
      title={
        <span className="flex items-center gap-2">
          {role.name}
          <Badge>{role.app ? `Role of ${role.app}` : "Combination role"}</Badge>
        </span>
      }
      description={role.description || undefined}
      actions={
        editable && (
          <>
            <Button
              variant="secondary"
              icon={<Pencil className="h-4 w-4" />}
              onClick={() => setEditing({ name: role.name, description: role.description, app: role.app ?? "" })}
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
                    title: `Delete role ${role.name}?`,
                    description: holders
                      ? `${holders} group(s) or user(s) hold this role and will lose its permissions.`
                      : "Nobody holds this role.",
                    confirmLabel: "Delete role",
                    danger: true,
                  })
                )
                  remove.mutate(undefined, { onSuccess: back });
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
          title={`Permissions · ${selected.length}`}
          description={
            role.app
              ? "This role belongs to one application: choose what it allows there. `access` lets people sign in to the app."
              : "A combination role can hold permissions of any application. `access` lets people sign in to the app."
          }
          actions={
            (catalog.data?.length ?? 0) > 3 && (
              <SearchInput value={filter} onChange={setFilter} placeholder="Filter" className="w-44" />
            )
          }
        >
          <ErrorNote error={catalog.error} />
          <div className="space-y-6">
            {apps.map((app) => {
              const chosen = selected.filter((s) => s.startsWith(`${app.key} `)).length;
              return (
                <div key={app.key}>
                  <div className="mb-1 flex items-center justify-between">
                    <h3 className="text-sm font-medium text-slate-900">
                      {app.name} <span className="ml-1 font-mono text-xs font-normal text-slate-400">{app.key}</span>
                    </h3>
                    {chosen > 0 && <Badge tone="green">{chosen} selected</Badge>}
                  </div>
                  <CheckList
                    searchable={false}
                    disabled={!editable}
                    options={app.permissions.map((p) => ({
                      value: id(app.key, p.value),
                      label: <span className="font-mono text-xs">{p.value}</span>,
                      hint: p.value === "access" ? "Sign in to this application" : p.description,
                    }))}
                    value={selected}
                    onChange={setSelected}
                  />
                </div>
              );
            })}
            {!catalog.isLoading && !apps.length && (
              <p className="text-sm text-slate-500">{needle ? "No applications match." : "No permissions yet."}</p>
            )}
          </div>
        </Card>

        <Card
          title="Who has this role"
          description={
            role.canGrant
              ? undefined
              : role.app
                ? "Given by the application's owner, or with applications:write."
                : "Given by people with the roles:assign permission."
          }
        >
          {role.app && (
            <label className="mb-4 flex items-start gap-2 border-b border-slate-100 pb-4 text-sm text-slate-700">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 accent-slate-900"
                checked={role.requestable}
                disabled={!editable || save.isPending}
                onChange={(e) => save.mutate({ requestable: e.target.checked })}
              />
              <span>
                People can ask for this role
                <span className="block text-xs text-slate-500">
                  Listed under Requests when the portal allows access requests. Each request waits for your decision.
                </span>
              </span>
            </label>
          )}
          <div className="mb-1.5 flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">Groups</p>
            {role.canGrant && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Plus className="h-3.5 w-3.5" />}
                onClick={() => setGive("group")}
              >
                Give to a group
              </Button>
            )}
          </div>
          {role.groups.length ? (
            <ul className="mb-4 space-y-1 text-sm">
              {role.groups.map((g) => (
                <li key={g.id} className="flex items-center justify-between gap-2">
                  {can(P.groupsRead) ? (
                    <Link to="/groups/$groupId" params={{ groupId: g.id }} className="hover:underline">
                      {g.name}
                    </Link>
                  ) : (
                    <span>{g.name}</span>
                  )}
                  {role.canGrant && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-red-700"
                      icon={<X className="h-3.5 w-3.5" />}
                      title={`Take this role from ${g.name}`}
                      onClick={async () => {
                        if (
                          await confirm({
                            title: `Take ${role.name} from ${g.name}?`,
                            description: "Every member of the group loses this role's permissions.",
                            confirmLabel: "Take away",
                            danger: true,
                          })
                        )
                          takeGroup.mutate(g.id);
                      }}
                    />
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mb-4 text-sm text-slate-500">None</p>
          )}
          <div className="mb-1.5 flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">Users directly</p>
            {role.canGrant && (
              <Button size="sm" variant="ghost" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setGive("user")}>
                Give to a user
              </Button>
            )}
          </div>
          {role.directUsers.length ? (
            <ul className="space-y-1 text-sm">
              {role.directUsers.map((u) => (
                <li key={u.userId} className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    {can(P.usersRead) ? (
                      <Link to="/users/$userId" params={{ userId: u.userId }} className="truncate hover:underline">
                        {u.email ?? u.userId}
                      </Link>
                    ) : (
                      <span className="truncate">{u.email ?? u.userId}</span>
                    )}
                    <ExpiryBadge at={u.expiresAt} />
                  </span>
                  {role.canGrant && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-red-700"
                      icon={<X className="h-3.5 w-3.5" />}
                      title={`Take this role from ${u.email ?? u.userId}`}
                      onClick={async () => {
                        if (
                          await confirm({
                            title: `Take ${role.name} from ${u.email ?? u.userId}?`,
                            confirmLabel: "Take away",
                            danger: true,
                          })
                        )
                          takeUser.mutate(u.userId);
                      }}
                    />
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">None</p>
          )}
        </Card>
      </div>

      <FormDialog
        open={give === "group"}
        onClose={closeGive}
        title={`Give ${role.name} to a group`}
        description="Every member of the group gets this role."
        submitLabel="Give role"
        submitting={giveGroup.isPending}
        submitDisabled={!target.groupId}
        onSubmit={() => giveGroup.mutate(target.groupId, { onSuccess: closeGive })}
      >
        <ErrorNote error={groupNames.error} />
        <Field label="Group">
          <Select value={target.groupId} onChange={(e) => setTarget({ ...target, groupId: e.target.value })} required>
            <option value="">Choose a group</option>
            {(groupNames.data ?? [])
              .filter((g) => !role.groups.some((x) => x.id === g.id))
              .map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
          </Select>
        </Field>
      </FormDialog>

      <FormDialog
        open={give === "user"}
        onClose={closeGive}
        title={`Give ${role.name} to a user`}
        description="For one-off exceptions. Prefer groups."
        submitLabel="Give role"
        submitting={giveUser.isPending}
        onSubmit={() =>
          giveUser.mutate({ email: target.email.trim(), expiresAt: endOfDay(target.end) }, { onSuccess: closeGive })
        }
      >
        <Field label="Email" hint="They must have signed in once with this address.">
          <Input
            type="email"
            value={target.email}
            onChange={(e) => setTarget({ ...target, email: e.target.value })}
            placeholder="person@example.com"
            required
          />
        </Field>
        <Field label="Last day" hint="Leave empty for no end date.">
          <ExpiryInput value={target.end} onChange={(end) => setTarget({ ...target, end })} />
        </Field>
      </FormDialog>

      <SaveBar
        dirty={editable && !sameSet(selected, saved)}
        saving={save.isPending}
        onSave={() =>
          save.mutate({
            permissions: selected.map((s) => {
              const [app, value] = s.split(" ");
              return { app, value };
            }),
          })
        }
        onDiscard={() => setSelected(saved)}
      />

      <FormDialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title="Edit role"
        submitLabel="Save"
        submitting={save.isPending}
        onSubmit={() =>
          editing &&
          save.mutate(
            // Which application a role belongs to is changed under Roles only (roles:write).
            appKey
              ? { name: editing.name, description: editing.description }
              : { name: editing.name, description: editing.description, app: editing.app || null },
            { onSuccess: () => setEditing(null) },
          )
        }
      >
        {editing && (
          <>
            <Field label="Name">
              <Input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} required />
            </Field>
            <Field label="Description">
              <Input
                value={editing.description}
                onChange={(e) => setEditing({ ...editing, description: e.target.value })}
              />
            </Field>
            {!appKey && (
              <Field
                label="Application"
                hint="A role of an application holds that application's permissions only, and its owner manages it and gives it out. All of this role's permissions must already be that application's."
              >
                <Select value={editing.app} onChange={(e) => setEditing({ ...editing, app: e.target.value })}>
                  <option value="">None: a combination role</option>
                  {(catalog.data ?? [])
                    .filter((a) => a.key !== PORTAL_APP)
                    .map((a) => (
                      <option key={a.key} value={a.key}>
                        {a.name}
                      </option>
                    ))}
                </Select>
              </Field>
            )}
          </>
        )}
      </FormDialog>
    </Page>
  );
}
