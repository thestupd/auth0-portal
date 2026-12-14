import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Pencil, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import {
  Badge,
  Button,
  Card,
  CheckList,
  ErrorNote,
  Field,
  FormDialog,
  Input,
  Page,
  PageSkeleton,
  SaveBar,
  SearchInput,
  useConfirm,
} from "@/components/ui";
import { type RoleDetail, useAction, useGet } from "@/lib/api";
import { Guard, hasPermission, useCan } from "@/lib/me";
import { P } from "@/shared/permissions";

export const Route = createFileRoute("/roles/$roleId")({
  component: () => (
    <Guard allowed={hasPermission(P.rolesRead)}>
      <RolePage />
    </Guard>
  ),
});

type Catalog = { key: string; name: string; permissions: { value: string; description?: string }[] }[];
const id = (app: string, value: string) => `${app} ${value}`;
const sameSet = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

function RolePage() {
  const { roleId } = Route.useParams();
  const can = useCan();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const path = `/roles/${encodeURIComponent(roleId)}`;
  const { data: role, error, isLoading } = useGet<RoleDetail>(path);
  const catalog = useGet<Catalog>("/roles/catalog");
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [editing, setEditing] = useState<{ name: string; description: string } | null>(null);
  const saved = role?.permissions.map((p) => id(p.app, p.value)) ?? [];
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the role reloads
  useEffect(() => setSelected(saved), [role]);

  const save = useAction((api, body: object) => api(path, { method: "PATCH", body }), { success: "Role saved" });
  const remove = useAction((api) => api(path, { method: "DELETE" }), { success: "Role deleted" });

  if (isLoading) return <PageSkeleton />;
  if (!role)
    return (
      <Page title="Role" crumbs={[{ to: "/roles", label: "Roles" }]}>
        <ErrorNote error={error} />
      </Page>
    );
  const editable = can(P.rolesWrite);
  const holders = role.groups.length + role.directUsers.length;
  const needle = filter.trim().toLowerCase();
  const apps = (catalog.data ?? []).filter(
    (a) =>
      !needle || `${a.name} ${a.key} ${a.permissions.map((p) => p.value).join(" ")}`.toLowerCase().includes(needle),
  );

  return (
    <Page
      crumbs={[{ to: "/roles", label: "Roles" }]}
      title={role.name}
      description={role.description || undefined}
      actions={
        editable && (
          <>
            <Button
              variant="secondary"
              icon={<Pencil className="h-4 w-4" />}
              onClick={() => setEditing({ name: role.name, description: role.description })}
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
                  remove.mutate(undefined, { onSuccess: () => navigate({ to: "/roles" }) });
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
          description="Choose what this role allows, per application. `access` lets people sign in to the app."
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
            {catalog.data && !apps.length && <p className="text-sm text-slate-500">No applications match.</p>}
          </div>
        </Card>

        <Card title="Who has this role">
          <p className="mb-1.5 text-xs font-medium text-slate-500">Groups</p>
          {role.groups.length ? (
            <div className="mb-4 flex flex-wrap gap-1.5">
              {role.groups.map((g) => (
                <Link key={g.id} to="/groups/$groupId" params={{ groupId: g.id }}>
                  <Badge>{g.name}</Badge>
                </Link>
              ))}
            </div>
          ) : (
            <p className="mb-4 text-sm text-slate-500">None</p>
          )}
          <p className="mb-1.5 text-xs font-medium text-slate-500">Users directly</p>
          {role.directUsers.length ? (
            <ul className="space-y-1 text-sm">
              {role.directUsers.map((u) => (
                <li key={u.userId}>
                  <Link to="/users/$userId" params={{ userId: u.userId }} className="hover:underline">
                    {u.email ?? u.userId}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">None</p>
          )}
        </Card>
      </div>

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
        onSubmit={() => editing && save.mutate(editing, { onSuccess: () => setEditing(null) })}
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
          </>
        )}
      </FormDialog>
    </Page>
  );
}
