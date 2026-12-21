import { Link } from "@tanstack/react-router";
import { Bot, KeyRound, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  Badge,
  Button,
  Card,
  CheckList,
  CopyValue,
  Dialog,
  EmptyState,
  ErrorNote,
  Field,
  FormDialog,
  Input,
  Table,
  Td,
  useConfirm,
} from "@/components/ui";
import {
  type ApiAccess as ApiAccessData,
  type Application,
  type ExternalAccess as External,
  type ServiceAccount,
  type ServiceAccountCredentials,
  useAction,
  useGet,
} from "@/lib/api";
import { useCan, useMe } from "@/lib/me";
import { P, PORTAL_APP } from "@/shared/permissions";

type Form = { name: string; description: string; permissions: string[] };
const blank: Form = { name: "", description: "", permissions: [] };

/** An application's service accounts: machine clients that call its API with the client-credentials grant. */
export function ServiceAccounts({ app }: { app: Application }) {
  const can = useCan();
  const { data: me } = useMe();
  const confirm = useConfirm();
  const path = `/applications/${app.key}/service-accounts`;
  const { data, error, isLoading } = useGet<ServiceAccount[]>(path);
  // null: closed; "new": creating; otherwise the account being edited.
  const [editing, setEditing] = useState<ServiceAccount | "new" | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [shown, setShown] = useState<{ name: string; creds: ServiceAccountCredentials } | null>(null);

  const create = useAction(
    (api, body: Form) =>
      api<{ account: ServiceAccount; credentials: ServiceAccountCredentials }>(path, { method: "POST", body }),
    { success: (_, v) => `Service account ${v.name} created` },
  );
  const update = useAction(
    (api, { clientId, body }: { clientId: string; body: Form }) =>
      api(`${path}/${encodeURIComponent(clientId)}`, { method: "PATCH", body }),
    { success: (_, v) => `Service account ${v.body.name} saved` },
  );
  const rotate = useAction((api, sa: ServiceAccount) =>
    api<ServiceAccountCredentials>(`${path}/${encodeURIComponent(sa.clientId)}/rotate-secret`, { method: "POST" }),
  );
  const remove = useAction(
    (api, sa: ServiceAccount) => api(`${path}/${encodeURIComponent(sa.clientId)}`, { method: "DELETE" }),
    { success: (_, v) => `Service account ${v.name} deleted` },
  );

  // The application's owner manages its service accounts too (never the portal's own application).
  const owner = Boolean(me?.ownedApps.includes(app.key));
  const manage = (can(P.applicationsWrite) && can(P.rolesAssign)) || owner;
  const canDelete = can(P.applicationsWrite) || owner;
  // A portal service account can only get portal permissions the creator holds (the API enforces it).
  const held = new Set<string>(me?.portalPermissions ?? []);
  const grantable = (value: string) => app.key !== PORTAL_APP || held.has(value);
  const options = app.permissions.map((p) => ({
    value: p.value,
    label: <code className="font-mono text-xs">{p.value}</code>,
    hint: grantable(p.value)
      ? p.value === "access"
        ? "The application's sign-in permission"
        : p.description
      : "You do not hold this permission, so you cannot give it",
  }));
  const open = (sa: ServiceAccount | "new") => {
    setForm(sa === "new" ? blank : { name: sa.name, description: sa.description, permissions: sa.permissions });
    setEditing(sa);
  };
  const submit = () => {
    if (editing === "new")
      create.mutate(form, {
        onSuccess: (r) => {
          setEditing(null);
          setShown({ name: r.account.name, creds: r.credentials });
        },
      });
    else if (editing) update.mutate({ clientId: editing.clientId, body: form }, { onSuccess: () => setEditing(null) });
  };
  // Unchecking a permission you do not hold is allowed; checking one is not.
  const before = editing && editing !== "new" ? editing.permissions : [];
  const blocked = form.permissions.filter((p) => !before.includes(p) && !grantable(p));

  // Only the portal still gets new ones: an application calls as itself (Machine access below).
  const retired = app.key !== PORTAL_APP;
  if (retired && !data?.length) return null;

  return (
    <Card
      flush
      title={`Service accounts · ${data?.length ?? 0}`}
      description={
        retired ? (
          <>
            Service accounts are retired: an application calls as itself, with the permissions under API access. These
            keep working until you delete them. Move each caller to the application's own client id and secret, then
            delete its account.
          </>
        ) : (
          <>
            For scripts, CI and other services that call <code className="font-mono">{app.audience}</code> without a
            person: they get tokens with the client-credentials grant, and never sign in.
          </>
        )
      }
      actions={
        manage &&
        !retired && (
          <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => open("new")}>
            New service account
          </Button>
        )
      }
    >
      <ErrorNote error={error} />
      <Table
        head={["Name", "Client ID", "Permissions", ""]}
        loading={isLoading}
        empty={
          <EmptyState
            icon={<Bot />}
            title="No service accounts"
            description="Create one to give a script or service its own credentials and permissions."
          />
        }
      >
        {(data ?? []).map((sa) => (
          <tr key={sa.clientId} className="group">
            <Td>
              <p className="font-medium text-slate-900">{sa.name}</p>
              {sa.description && <p className="text-xs text-slate-500">{sa.description}</p>}
            </Td>
            <Td>
              <code className="font-mono text-xs text-slate-600">{sa.clientId}</code>
            </Td>
            <Td>
              <div className="flex flex-wrap gap-1">
                {sa.permissions.length ? (
                  sa.permissions.map((p) => <Badge key={p}>{p}</Badge>)
                ) : (
                  <span className="text-xs text-slate-400">None</span>
                )}
              </div>
            </Td>
            <Td className="whitespace-nowrap text-right">
              {manage && (
                <>
                  <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => open(sa)}>
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<KeyRound className="h-3.5 w-3.5" />}
                    loading={rotate.isPending && rotate.variables?.clientId === sa.clientId}
                    onClick={async () => {
                      if (
                        await confirm({
                          title: `New secret for ${sa.name}?`,
                          description:
                            "The current secret stops working at once. Tokens already issued stay valid until they expire.",
                          confirmLabel: "Rotate secret",
                          danger: true,
                        })
                      )
                        rotate.mutate(sa, { onSuccess: (creds) => setShown({ name: sa.name, creds }) });
                    }}
                  >
                    Rotate secret
                  </Button>
                </>
              )}
              {canDelete && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-red-700"
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: `Delete ${sa.name}?`,
                        description:
                          "Its credentials stop working at once. Tokens already issued stay valid until they expire.",
                        confirmLabel: "Delete service account",
                        danger: true,
                      })
                    )
                      remove.mutate(sa);
                  }}
                >
                  Delete
                </Button>
              )}
            </Td>
          </tr>
        ))}
      </Table>

      <FormDialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === "new" ? "New service account" : `Edit ${editing ? editing.name : ""}`}
        description={editing === "new" ? "Its secret is shown once, right after it is created." : undefined}
        submitLabel={editing === "new" ? "Create service account" : "Save"}
        submitting={create.isPending || update.isPending}
        submitDisabled={!form.name.trim() || blocked.length > 0}
        onSubmit={submit}
      >
        <Field label="Name">
          <Input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="deploy-bot"
            required
            autoFocus
          />
        </Field>
        <Field label="Description">
          <Input
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="What uses it"
          />
        </Field>
        <Field label="Permissions" hint="Listed in the scope (and permissions) claim of its access tokens.">
          <CheckList
            options={options}
            value={form.permissions}
            onChange={(permissions) => setForm({ ...form, permissions })}
          />
        </Field>
      </FormDialog>

      <Dialog
        open={shown !== null}
        onClose={() => setShown(null)}
        title={`Credentials for ${shown?.name ?? ""}`}
        description="Copy the secret now: it is not shown again. Rotate it to get a new one."
        footer={<Button onClick={() => setShown(null)}>Done</Button>}
      >
        {shown && <CredentialsView creds={shown.creds} />}
      </Dialog>
    </Card>
  );
}

function CredentialsView({ creds }: { creds: ServiceAccountCredentials }) {
  const curl = `curl -s ${creds.tokenUrl} \\
  -H 'content-type: application/json' \\
  -d '{"grant_type":"client_credentials","client_id":"${creds.clientId}","client_secret":"${creds.clientSecret}","audience":"${creds.audience}"}'`;
  return (
    <div className="space-y-4">
      <dl className="grid gap-3 text-sm sm:grid-cols-[7rem_1fr] sm:items-center">
        <dt className="text-slate-500">Client ID</dt>
        <dd className="min-w-0">
          <CopyValue value={creds.clientId} />
        </dd>
        <dt className="text-slate-500">Client secret</dt>
        <dd className="min-w-0">
          <CopyValue value={creds.clientSecret} />
        </dd>
        <dt className="text-slate-500">Token URL</dt>
        <dd className="min-w-0">
          <CopyValue value={creds.tokenUrl} />
        </dd>
        <dt className="text-slate-500">Audience</dt>
        <dd className="min-w-0">
          <CopyValue value={creds.audience} />
        </dd>
      </dl>
      <div>
        <p className="mb-1.5 text-xs font-medium text-slate-500">Get a token</p>
        <pre className="overflow-x-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">{curl}</pre>
      </div>
    </div>
  );
}

/**
 * Service accounts of other applications that may call this one: each got its permissions here
 * through an approved access request. Shown only when there are any.
 */
const CALLS_AS = {
  service: "A service account",
  application: "Itself",
  delegated: "Its signed-in users",
} as const;

/**
 * What this application may call: other applications' APIs, as itself (its own client id and
 * secret) or for whoever is signed in to it. Asked for on the Requests page; the other
 * application's owner decides.
 */
export function ApiAccess({ app }: { app: Application }) {
  const can = useCan();
  const { data: me } = useMe();
  const path = `/applications/${app.key}/api-access`;
  const { data } = useGet<ApiAccessData>(path);
  const [own, setOwn] = useState<string[] | null>(null);
  const save = useAction((api, permissions: string[]) => api(`${path}/own`, { method: "PUT", body: { permissions } }), {
    success: "API access saved",
  });
  if (!data?.hasClient) return null;
  const asks = me?.selfService.requests;
  const manage = (can(P.applicationsWrite) && can(P.rolesAssign)) || Boolean(me?.ownedApps.includes(app.key));
  // A public client has no secret, so nothing it could call as itself: only what it does for its users.
  const rows = [
    ...(data.public
      ? []
      : [
          {
            app: app.key,
            name: `${app.name} (its own API)`,
            kind: "application" as const,
            permissions: data.own,
            own: true,
          },
        ]),
    ...data.access.filter((a) => !data.public || a.kind === "delegated").map((a) => ({ ...a, own: false })),
  ];
  return (
    <>
      <Card
        title="API access"
        description={
          data.public ? (
            <>
              {app.name}'s client is public (no secret), so it cannot call anything as itself: only for whoever is
              signed in to it.
              {data.enforced
                ? " On another application that needs an approved request."
                : " On another application that needs no approval, and is limited to what each person may do there."}{" "}
              A part of it that runs on a server and calls without a person needs its own application, registered as a
              web application.
            </>
          ) : (
            <>
              What {app.name} may call with its own client id and secret, no one signed in: its own API with the
              permissions you choose, and other applications once their owner approved a request.
              {data.enforced
                ? " Acting for its signed-in users on another application needs an approved request too."
                : " For its signed-in users it may call any application, limited to what each person may do there."}
            </>
          )
        }
        actions={
          asks && (
            <Link to="/requests" className="text-sm font-medium text-slate-700 underline">
              Request access to another application
            </Link>
          )
        }
        flush
      >
        <Table
          head={["Application", "Calls as", "Permissions", ""]}
          empty={
            <p className="px-5 py-8 text-center text-sm text-slate-500">
              {data.enforced
                ? `${app.name} has not been approved to act for its users on another application.`
                : "Nothing to list: no approval is needed."}
            </p>
          }
        >
          {rows.map((a) => (
            <tr key={`${a.app} ${a.kind}`}>
              <Td>
                <span className="block font-medium text-slate-900">{a.name}</span>
                <span className="block font-mono text-xs text-slate-500">api://{a.app}</span>
              </Td>
              <Td className="text-slate-600">{CALLS_AS[a.kind]}</Td>
              <Td>
                {a.permissions.length ? (
                  <span className="flex flex-wrap gap-1">
                    {a.permissions.map((p) => (
                      <Badge key={p}>{p}</Badge>
                    ))}
                  </span>
                ) : (
                  <span className="text-slate-400">None</span>
                )}
              </Td>
              <Td className="text-right">
                {a.own && manage && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Pencil className="h-3.5 w-3.5" />}
                    onClick={() => setOwn(data.own)}
                  >
                    Edit
                  </Button>
                )}
              </Td>
            </tr>
          ))}
        </Table>
        {!data.public && (
          <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
            To call as itself: ask <span className="font-mono">{data.tokenUrl}</span> for a token with{" "}
            <span className="font-mono">grant_type=client_credentials</span>, client id{" "}
            <span className="font-mono">{data.clientId}</span>, the application's secret, and the{" "}
            <span className="font-mono">api://</span> address above as <span className="font-mono">audience</span>. Keep
            the token until it runs out: each one counts toward the monthly machine tokens.
          </p>
        )}
      </Card>

      <FormDialog
        open={own !== null}
        onClose={() => setOwn(null)}
        title={`What ${app.name} may do on its own API`}
        description="As itself, with its client id and secret. Anyone holding the secret gets these permissions."
        submitLabel="Save"
        submitting={save.isPending}
        onSubmit={() => own && save.mutate(own, { onSuccess: () => setOwn(null) })}
      >
        {own && (
          <Field label="Permissions" hint="Listed in the scope (and permissions) claim of its access tokens.">
            <CheckList
              options={app.permissions.map((p) => ({
                value: p.value,
                label: <code className="font-mono text-xs">{p.value}</code>,
                hint: p.value === "access" ? "The application's sign-in permission" : p.description,
              }))}
              value={own}
              onChange={setOwn}
            />
          </Field>
        )}
      </FormDialog>
    </>
  );
}

export function ExternalAccess({ app }: { app: Application }) {
  const can = useCan();
  const { data: me } = useMe();
  const confirm = useConfirm();
  const path = `/applications/${app.key}/external-access`;
  const { data } = useGet<External[]>(path);
  const revoke = useAction(
    (api, e: External) =>
      api(`${path}/${encodeURIComponent(e.clientId)}${e.kind === "delegated" ? "?kind=delegated" : ""}`, {
        method: "DELETE",
      }),
    { success: (_, e) => `${e.name} can no longer call ${app.name}${e.kind === "delegated" ? " for its users" : ""}` },
  );
  const manage = (can(P.applicationsWrite) && can(P.rolesAssign)) || Boolean(me?.ownedApps.includes(app.key));
  if (!data?.length) return null;
  return (
    <Card
      title={`Access from other applications · ${data.length}`}
      description="Other applications that may call this one: as themselves, through a service account, or for their signed-in users. Each was approved through an access request."
      flush
    >
      <Table head={["Caller", "Application", "Calls as", "Permissions", ""]}>
        {data.map((e) => (
          <tr key={`${e.clientId} ${e.kind}`}>
            <Td>
              <span className="block font-medium text-slate-900">{e.name}</span>
              <span className="block font-mono text-xs text-slate-500">{e.clientId}</span>
            </Td>
            <Td className="font-mono text-xs text-slate-600">{e.app}</Td>
            <Td className="text-slate-600">{CALLS_AS[e.kind]}</Td>
            <Td>
              <span className="flex flex-wrap gap-1">
                {e.permissions.map((p) => (
                  <Badge key={p}>{p}</Badge>
                ))}
              </span>
            </Td>
            <Td className="text-right">
              {manage && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-red-700"
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: `Remove ${e.name}'s access to ${app.name}${e.kind === "delegated" ? " for its signed-in users" : ""}?`,
                        description:
                          "It can no longer get tokens for this application. Tokens it already has run out on their own.",
                        confirmLabel: "Remove access",
                        danger: true,
                      })
                    )
                      revoke.mutate(e);
                  }}
                >
                  Remove
                </Button>
              )}
            </Td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}
