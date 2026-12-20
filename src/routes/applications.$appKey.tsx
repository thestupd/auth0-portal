import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Eye, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { ServiceAccounts } from "@/components/service-accounts";
import {
  type Activity,
  ActivityList,
  Badge,
  Button,
  Card,
  CopyValue,
  ErrorNote,
  Field,
  FormDialog,
  Input,
  Page,
  PageSkeleton,
  SaveBar,
  Table,
  Td,
  Textarea,
  useConfirm,
} from "@/components/ui";
import { type Application, type AppOwner, type AppRole, useAction, useGet } from "@/lib/api";
import { Guard, hasPermission, useCan, useMe } from "@/lib/me";
import { P } from "@/shared/permissions";

export const Route = createFileRoute("/applications/$appKey")({
  component: Guarded,
});

/** For applications:read, and for the application's owner. */
function Guarded() {
  const { appKey } = Route.useParams();
  return (
    <Guard allowed={(me) => hasPermission(P.applicationsRead)(me) || me.ownedApps.includes(appKey)}>
      <AppPage />
    </Guard>
  );
}

type Form = { name: string; description: string; launchUrl: string; callbacks: string; logoutUrls: string };
const lines = (s: string) =>
  s
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
const toForm = (a: Application): Form => ({
  name: a.name,
  description: a.client?.description ?? "",
  launchUrl: a.client?.launchUrl ?? "",
  callbacks: (a.client?.callbacks ?? []).join("\n"),
  logoutUrls: (a.client?.logoutUrls ?? []).join("\n"),
});

function AppPage() {
  const { appKey } = Route.useParams();
  const can = useCan();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const path = `/applications/${appKey}`;
  const { data: app, error, isLoading } = useGet<Application>(path);
  const [form, setForm] = useState<Form | null>(null);
  const [adding, setAdding] = useState(false);
  const [perm, setPerm] = useState({ value: "", description: "" });
  const [secret, setSecret] = useState<string | null>(null);
  useEffect(() => {
    if (app) setForm(toForm(app));
  }, [app]);

  const save = useAction((api, body: object) => api(path, { method: "PATCH", body }), { success: "Application saved" });
  const addPerm = useAction((api, body: typeof perm) => api(`${path}/permissions`, { method: "POST", body }), {
    success: (_, v) => `Permission ${v.value} added`,
  });
  const delPerm = useAction(
    (api, value: string) => api(`${path}/permissions/${encodeURIComponent(value)}`, { method: "DELETE" }),
    { success: (_, v) => `Permission ${v} deleted` },
  );
  const remove = useAction((api) => api(path, { method: "DELETE" }), { success: "Application deleted" });
  const reveal = useAction((api) => api<{ clientSecret: string }>(`${path}/secret`));

  if (isLoading || (app && !form)) return <PageSkeleton />;
  if (!app || !form)
    return (
      <Page title="Application" crumbs={[{ to: "/applications", label: "Applications" }]}>
        <ErrorNote error={error} />
      </Page>
    );
  const editable = can(P.applicationsWrite);
  const dirty = JSON.stringify(form) !== JSON.stringify(toForm(app));
  const body = (createClient = false) => ({
    name: form.name,
    description: form.description,
    launchUrl: form.launchUrl,
    callbacks: lines(form.callbacks),
    logoutUrls: lines(form.logoutUrls),
    createClient,
  });

  return (
    <Page
      crumbs={[{ to: "/applications", label: "Applications" }]}
      title={
        <span className="flex items-center gap-2">
          {app.name}
          {app.builtIn && <Badge>Built-in</Badge>}
        </span>
      }
      description={<code className="font-mono text-xs">{app.audience}</code>}
      actions={
        editable &&
        !app.builtIn && (
          <Button
            variant="secondary"
            className="text-red-700"
            icon={<Trash2 className="h-4 w-4" />}
            onClick={async () => {
              if (
                await confirm({
                  title: `Delete ${app.name}?`,
                  description:
                    "Its permissions are removed from every role, its sign-in client is deleted, and nobody can sign in to it through Auth0.",
                  confirmLabel: "Delete application",
                  danger: true,
                })
              )
                remove.mutate(undefined, { onSuccess: () => navigate({ to: "/applications" }) });
            }}
          >
            Delete
          </Button>
        )
      }
    >
      <Card
        flush
        title={`Permissions · ${app.permissions.length}`}
        description={
          <>
            Apps read these from the <code className="font-mono">permissions</code> claim of access tokens for{" "}
            <code className="font-mono">{app.audience}</code>.
          </>
        }
        actions={
          editable &&
          !app.builtIn && (
            <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setAdding(true)}>
              Add permission
            </Button>
          )
        }
      >
        <Table head={["Permission", "Description", ""]}>
          {app.permissions.map((p) => (
            <tr key={p.value} className="group">
              <Td>
                <code className="font-mono text-xs">{p.value}</code>
                {p.value === "access" && (
                  <span className="ml-2">
                    <Badge tone="green">Built-in</Badge>
                  </span>
                )}
              </Td>
              <Td className="text-slate-600">{p.value === "access" ? "Allows signing in" : p.description}</Td>
              <Td className="text-right">
                {editable && p.value !== "access" && !app.builtIn && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-red-700 sm:opacity-0 sm:group-hover:opacity-100"
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                    onClick={async () => {
                      if (
                        await confirm({
                          title: `Delete permission ${p.value}?`,
                          description: "It is removed from every role that includes it.",
                          confirmLabel: "Delete",
                          danger: true,
                        })
                      )
                        delPerm.mutate(p.value);
                    }}
                  >
                    Delete
                  </Button>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      </Card>

      <Card title="Details">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name">
            <Input
              value={form.name}
              disabled={!editable}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </Field>
          {app.client && (
            <Field label="Launch URL" hint="Shown on My apps for people who can open it.">
              <Input
                type="url"
                value={form.launchUrl}
                disabled={!editable}
                onChange={(e) => setForm({ ...form, launchUrl: e.target.value })}
                placeholder="https://app.example.com"
              />
            </Field>
          )}
          {app.client && (
            <Field label="Description">
              <Input
                value={form.description}
                disabled={!editable}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </Field>
          )}
        </div>
      </Card>

      {app.client ? (
        <Card
          title="Sign-in client (OIDC)"
          description="Use these values to configure the application's Auth0 / OIDC login."
        >
          <div className="space-y-4">
            <dl className="grid gap-3 text-sm sm:grid-cols-[9rem_1fr] sm:items-center">
              <dt className="text-slate-500">Client ID</dt>
              <dd>
                <CopyValue value={app.client.clientId} />
              </dd>
              {editable && (
                <>
                  <dt className="text-slate-500">Client secret</dt>
                  <dd>
                    {secret ? (
                      <CopyValue value={secret} />
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<Eye className="h-3.5 w-3.5" />}
                        loading={reveal.isPending}
                        onClick={() => reveal.mutate(undefined, { onSuccess: (r) => setSecret(r.clientSecret) })}
                      >
                        Reveal (recorded in audit log)
                      </Button>
                    )}
                  </dd>
                </>
              )}
            </dl>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Callback URLs" hint="One per line.">
                <Textarea
                  value={form.callbacks}
                  disabled={!editable}
                  onChange={(e) => setForm({ ...form, callbacks: e.target.value })}
                  placeholder="https://app.example.com/callback"
                />
              </Field>
              <Field label="Logout URLs" hint="One per line.">
                <Textarea
                  value={form.logoutUrls}
                  disabled={!editable}
                  onChange={(e) => setForm({ ...form, logoutUrls: e.target.value })}
                />
              </Field>
            </div>
          </div>
        </Card>
      ) : (
        !app.builtIn && (
          <Card title="Sign-in client (OIDC)">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-slate-500">
                This application has no sign-in client. Add one if people sign in to it through Auth0.
              </p>
              {editable && (
                <Button variant="secondary" loading={save.isPending} onClick={() => save.mutate(body(true))}>
                  Create sign-in client
                </Button>
              )}
            </div>
          </Card>
        )
      )}

      {!app.builtIn && <Owner path={path} />}

      <AppRoles path={path} appKey={app.key} />

      {can(P.applicationsRead) && <ServiceAccounts app={app} />}

      {app.client && can(P.usersRead) && <AppActivity path={path} />}

      <SaveBar
        dirty={editable && dirty}
        saving={save.isPending}
        onSave={() => save.mutate(body())}
        onDiscard={() => setForm(toForm(app))}
      />

      <FormDialog
        open={adding}
        onClose={() => setAdding(false)}
        title="Add permission"
        submitLabel="Add permission"
        submitting={addPerm.isPending}
        onSubmit={() =>
          addPerm.mutate(perm, {
            onSuccess: () => {
              setAdding(false);
              setPerm({ value: "", description: "" });
            },
          })
        }
      >
        <Field
          label="Permission"
          hint={
            <>
              Format <code className="font-mono">resource:action</code>, e.g. dashboards:edit
            </>
          }
        >
          <Input
            value={perm.value}
            onChange={(e) => setPerm({ ...perm, value: e.target.value.toLowerCase() })}
            placeholder="dashboards:edit"
            required
            autoFocus
          />
        </Field>
        <Field label="Description">
          <Input
            value={perm.description}
            onChange={(e) => setPerm({ ...perm, description: e.target.value })}
            placeholder="What it allows"
          />
        </Field>
      </FormDialog>
    </Page>
  );
}

/** The one person who gives this application's roles to groups and users. */
function Owner({ path }: { path: string }) {
  const can = useCan();
  const confirm = useConfirm();
  const { data: owner, error, isLoading } = useGet<AppOwner | null>(`${path}/owner`);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const set = useAction((api, v: string) => api(`${path}/owner`, { method: "PUT", body: { email: v } }), {
    success: (_, v) => `${v} is now the owner`,
  });
  const remove = useAction((api) => api(`${path}/owner`, { method: "DELETE" }), { success: "Owner removed" });
  // Naming the owner hands out the right to give roles, so it needs both (as the API checks).
  const manage = can(P.applicationsWrite) && can(P.rolesAssign);
  const close = () => {
    setOpen(false);
    setEmail("");
  };
  return (
    <Card
      title="Owner"
      description="The owner gives this application's roles to groups and users, and takes them away. One owner per application."
      actions={
        manage && (
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
            {owner ? "Change owner" : "Set owner"}
          </Button>
        )
      }
    >
      <ErrorNote error={error} />
      {owner ? (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <span>
            <span className="font-medium text-slate-900">{owner.name ?? owner.email ?? owner.userId}</span>
            {owner.name && owner.email && <span className="ml-2 text-slate-500">{owner.email}</span>}
          </span>
          {manage && (
            <Button
              size="sm"
              variant="ghost"
              className="text-red-700"
              onClick={async () => {
                if (
                  await confirm({
                    title: "Remove the owner?",
                    description:
                      "Roles they gave stay. Until there is a new owner, only people with roles:assign can give this application's roles.",
                    confirmLabel: "Remove owner",
                    danger: true,
                  })
                )
                  remove.mutate();
              }}
            >
              Remove
            </Button>
          )}
        </div>
      ) : (
        !isLoading && (
          <p className="text-sm text-slate-500">
            No owner. Only people with the roles:assign permission can give this application's roles.
          </p>
        )
      )}

      <FormDialog
        open={open}
        onClose={close}
        title={owner ? "Change owner" : "Set owner"}
        description={owner ? "The new owner takes the place of the current one." : undefined}
        submitLabel="Save"
        submitting={set.isPending}
        onSubmit={() => set.mutate(email.trim(), { onSuccess: close })}
      >
        <Field label="Email" hint="They must have signed in once with this address.">
          <Input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="person@example.com"
            required
            autoFocus
          />
        </Field>
      </FormDialog>
    </Card>
  );
}

/** The roles that belong to this application; each role's page is where it is given to groups and users. */
function AppRoles({ path, appKey }: { path: string; appKey: string }) {
  const can = useCan();
  const { data: me } = useMe();
  const visible = (can(P.rolesRead) && can(P.applicationsRead)) || Boolean(me?.ownedApps.includes(appKey));
  const { data, error, isLoading } = useGet<AppRole[]>(visible ? `${path}/roles` : null);
  if (!visible) return null;
  return (
    <Card
      flush
      title={`Roles · ${data?.length ?? 0}`}
      description="Roles made of this application's permissions. Open a role to give it to a group or a user."
    >
      <ErrorNote error={error} />
      <Table
        head={["Role", "Description"]}
        loading={isLoading}
        empty={<p className="px-5 py-6 text-sm text-slate-500">No role uses this application's permissions yet.</p>}
      >
        {data?.map((r) => (
          <tr key={r.id}>
            <Td>
              <Link to="/roles/$roleId" params={{ roleId: r.id }} className="font-medium hover:underline">
                {r.name}
              </Link>
              {r.shared && (
                <span className="ml-2" title="Also holds permissions of another application">
                  <Badge tone="amber">Mixed</Badge>
                </span>
              )}
            </Td>
            <Td className="text-slate-600">{r.description}</Td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

function AppActivity({ path }: { path: string }) {
  const { data, error, isLoading } = useGet<Activity[]>(`${path}/activity`);
  return (
    <Card title="Recent sign-ins" description="Who signed in, and who was turned away for lacking access." flush>
      <ErrorNote error={error} />
      <ActivityList items={data} loading={isLoading} show="user" />
    </Card>
  );
}
