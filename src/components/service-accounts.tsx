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
  Select,
  Table,
  Td,
  Textarea,
  useConfirm,
} from "@/components/ui";
import {
  type ApiAccess as ApiAccessData,
  type AppClient,
  type Application,
  CLIENT_TYPE_LABEL,
  CLIENT_TYPE_SHORT,
  type ClientType,
  clientHasSecret,
  type ExternalAccess as External,
  type ServiceAccountCredentials,
  SIGN_IN_TYPES,
  useAction,
  useGet,
} from "@/lib/api";
import { useCan, useMe } from "@/lib/me";
import { P, PORTAL_APP } from "@/shared/permissions";

type Form = {
  name: string;
  type: ClientType;
  description: string;
  callbacks: string;
  logoutUrls: string;
  permissions: string[];
};
const lines = (v: string) =>
  v
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * An application's clients: what signs people in to it and what calls as it. Each client with a
 * secret can be given some of the application's permissions as itself, for jobs, scripts and CI.
 */
export function Clients({ app }: { app: Application }) {
  const can = useCan();
  const { data: me } = useMe();
  const confirm = useConfirm();
  const path = `/applications/${app.key}/clients`;
  const { data, error, isLoading } = useGet<AppClient[]>(path);
  const portal = app.key === PORTAL_APP;
  const blank: Form = {
    name: "",
    type: portal ? "machine" : "web",
    description: "",
    callbacks: "",
    logoutUrls: "",
    permissions: [],
  };
  // null: closed; "new": adding; otherwise the client being edited.
  const [editing, setEditing] = useState<AppClient | "new" | null>(null);
  const [form, setForm] = useState<Form>(blank);
  const [granting, setGranting] = useState<{ client: AppClient; permissions: string[] } | null>(null);
  const [shown, setShown] = useState<{ name: string; creds: ServiceAccountCredentials } | null>(null);

  const body = (f: Form) => ({
    name: f.name.trim(),
    type: f.type,
    description: f.description,
    callbacks: lines(f.callbacks),
    logoutUrls: lines(f.logoutUrls),
  });
  const create = useAction(
    (api, f: Form) => api<AppClient>(path, { method: "POST", body: { ...body(f), permissions: f.permissions } }),
    { success: (_, f) => `Client ${f.name} added` },
  );
  const update = useAction(
    (api, v: { clientId: string; f: Form }) =>
      api(`${path}/${encodeURIComponent(v.clientId)}`, { method: "PATCH", body: body(v.f) }),
    { success: (_, v) => `Client ${v.f.name} saved` },
  );
  const grant = useAction(
    (api, v: { client: AppClient; permissions: string[] }) =>
      api(`${path}/${encodeURIComponent(v.client.clientId)}/permissions`, {
        method: "PUT",
        body: { permissions: v.permissions },
      }),
    { success: (_, v) => `Permissions of ${v.client.name} saved` },
  );
  const reveal = useAction((api, cl: AppClient) =>
    api<ServiceAccountCredentials>(`${path}/${encodeURIComponent(cl.clientId)}/secret`),
  );
  const rotate = useAction((api, cl: AppClient) =>
    api<ServiceAccountCredentials>(`${path}/${encodeURIComponent(cl.clientId)}/rotate-secret`, { method: "POST" }),
  );
  const remove = useAction(
    (api, cl: AppClient) => api(`${path}/${encodeURIComponent(cl.clientId)}`, { method: "DELETE" }),
    { success: (_, cl) => `Client ${cl.name} deleted` },
  );

  const manage = (can(P.applicationsWrite) && can(P.rolesAssign)) || Boolean(me?.ownedApps.includes(app.key));
  // A client of the portal itself can only get portal permissions its maker holds (the API enforces it).
  const held = new Set<string>(me?.portalPermissions ?? []);
  const grantable = (value: string) => !portal || held.has(value);
  const options = app.permissions.map((p) => ({
    value: p.value,
    label: <code className="font-mono text-xs">{p.value}</code>,
    hint: grantable(p.value)
      ? p.value === "access"
        ? "The application's sign-in permission"
        : p.description
      : "You do not hold this permission, so you cannot give it",
  }));
  const blockedIn = (wanted: string[], before: string[]) => wanted.filter((p) => !before.includes(p) && !grantable(p));
  const open = (cl: AppClient | "new") => {
    setForm(
      cl === "new"
        ? blank
        : {
            name: cl.name,
            type: cl.type,
            description: cl.description,
            callbacks: cl.callbacks.join("\n"),
            logoutUrls: cl.logoutUrls.join("\n"),
            permissions: cl.permissions,
          },
    );
    setEditing(cl);
  };
  const submit = () => {
    if (editing === "new") create.mutate(form, { onSuccess: () => setEditing(null) });
    else if (editing) update.mutate({ clientId: editing.clientId, f: form }, { onSuccess: () => setEditing(null) });
  };
  const signIn = form.type !== "machine";
  const types = portal
    ? (["machine"] as ClientType[])
    : editing && editing !== "new"
      ? editing.type === "machine"
        ? (["machine"] as ClientType[])
        : [...SIGN_IN_TYPES]
      : ([...SIGN_IN_TYPES, "machine"] as ClientType[]);

  if (!manage && !data?.length) return null;
  return (
    <Card
      flush
      title={`Clients · ${data?.length ?? 0}`}
      description={
        portal ? (
          <>
            Machine clients that call the portal's own API (<code className="font-mono">{app.audience}</code>) without a
            person, such as a CI job. People sign in through the portal itself.
          </>
        ) : (
          <>
            Everything that signs people in to {app.name} or calls as it: a web application, a single-page or native
            app, a machine client for a job or CI. Each has its own client id; those with a secret can be given some of{" "}
            {app.name}'s permissions as themselves.
          </>
        )
      }
      actions={
        manage && (
          <Button
            size="sm"
            className="whitespace-nowrap"
            icon={<Plus className="h-3.5 w-3.5" />}
            onClick={() => open("new")}
          >
            Add client
          </Button>
        )
      }
    >
      <ErrorNote error={error} />
      <Table
        head={["Client", "Type", "Permissions as itself", ""]}
        loading={isLoading}
        empty={
          <EmptyState
            icon={<Bot />}
            title="No clients"
            description={
              portal
                ? "Add a machine client to give a script or service its own credentials and permissions."
                : "Add a client for people to sign in through, or a machine client for a job or script."
            }
          />
        }
      >
        {(data ?? []).map((cl) => (
          <tr key={cl.clientId} className="group">
            <Td>
              <p className="font-medium text-slate-900">
                {cl.name} {cl.primary && <Badge>Main sign-in client</Badge>}
              </p>
              <p className="font-mono text-xs text-slate-500">{cl.clientId}</p>
              {cl.description && !cl.primary && <p className="text-xs text-slate-500">{cl.description}</p>}
            </Td>
            <Td className="text-slate-600">{CLIENT_TYPE_SHORT[cl.type]}</Td>
            <Td>
              {!clientHasSecret(cl.type) ? (
                <span className="text-slate-400">No secret: only for its signed-in users</span>
              ) : cl.permissions.length ? (
                <span className="flex flex-wrap gap-1">
                  {cl.permissions.map((p) => (
                    <Badge key={p}>{p}</Badge>
                  ))}
                </span>
              ) : (
                <span className="text-slate-400">None</span>
              )}
            </Td>
            <Td className="text-right whitespace-nowrap">
              {manage && (
                <>
                  {clientHasSecret(cl.type) && (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<KeyRound className="h-3.5 w-3.5" />}
                        loading={reveal.isPending && reveal.variables?.clientId === cl.clientId}
                        title="Show the client id and secret (recorded in the audit log)"
                        onClick={() => reveal.mutate(cl, { onSuccess: (creds) => setShown({ name: cl.name, creds }) })}
                      >
                        Secret
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setGranting({ client: cl, permissions: cl.permissions })}
                      >
                        Permissions
                      </Button>
                    </>
                  )}
                  {!cl.primary && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Pencil className="h-3.5 w-3.5" />}
                      title="Edit"
                      aria-label={`Edit ${cl.name}`}
                      onClick={() => open(cl)}
                    />
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-red-700"
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                    title="Delete"
                    aria-label={`Delete ${cl.name}`}
                    onClick={async () => {
                      if (
                        await confirm({
                          title: `Delete the client ${cl.name}?`,
                          description:
                            cl.type === "machine"
                              ? "Whatever uses its client id and secret stops getting tokens. Tokens it already has run out on their own."
                              : "Nobody can sign in through it any more, and its access to other applications goes with it.",
                          confirmLabel: "Delete client",
                          danger: true,
                        })
                      )
                        remove.mutate(cl);
                    }}
                  />
                </>
              )}
            </Td>
          </tr>
        ))}
      </Table>

      <FormDialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === "new" ? "Add client" : `Edit ${editing?.name ?? ""}`}
        description={
          editing === "new"
            ? "Its client id is made by Auth0. For a type with a secret, find the secret under Secret afterwards."
            : undefined
        }
        submitLabel={editing === "new" ? "Add client" : "Save"}
        submitting={create.isPending || update.isPending}
        submitDisabled={!form.name.trim() || blockedIn(form.permissions, []).length > 0}
        onSubmit={submit}
      >
        <Field label="Name">
          <Input
            value={form.name}
            maxLength={100}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder={signIn ? "Mobile app" : "nightly-export"}
            required
            autoFocus
          />
        </Field>
        <Field
          label="Type"
          hint={
            form.type === "machine"
              ? "Calls with its client id and secret. Each token counts toward the monthly machine tokens."
              : form.type === "web"
                ? "Signs people in, and can also call as itself with its secret."
                : "Signs people in with PKCE and no secret. It cannot call anything as itself."
          }
        >
          <Select
            value={form.type}
            disabled={types.length === 1}
            onChange={(e) => {
              const type = e.target.value as ClientType;
              setForm({ ...form, type, permissions: clientHasSecret(type) ? form.permissions : [] });
            }}
          >
            {types.map((t) => (
              <option key={t} value={t}>
                {CLIENT_TYPE_LABEL[t]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Description">
          <Input
            value={form.description}
            maxLength={140}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        </Field>
        {signIn && (
          <>
            <Field label="Callback URLs" hint="One per line.">
              <Textarea
                value={form.callbacks}
                onChange={(e) => setForm({ ...form, callbacks: e.target.value })}
                placeholder="https://app.example.com/callback"
              />
            </Field>
            <Field label="Logout URLs" hint="One per line.">
              <Textarea value={form.logoutUrls} onChange={(e) => setForm({ ...form, logoutUrls: e.target.value })} />
            </Field>
          </>
        )}
        {editing === "new" && clientHasSecret(form.type) && (
          <Field
            label="Permissions as itself"
            hint={`What it may do on ${app.name}'s API with its secret, no one signed in. Change it later under Permissions.`}
          >
            <CheckList
              options={options}
              value={form.permissions}
              onChange={(permissions) => setForm({ ...form, permissions })}
            />
          </Field>
        )}
      </FormDialog>

      <FormDialog
        open={granting !== null}
        onClose={() => setGranting(null)}
        title={`What ${granting?.client.name ?? ""} may do as itself`}
        description={`On ${app.name}'s API, with its client id and secret and no one signed in. Anyone holding the secret gets these.`}
        submitLabel="Save"
        submitting={grant.isPending}
        submitDisabled={Boolean(granting && blockedIn(granting.permissions, granting.client.permissions).length)}
        onSubmit={() => granting && grant.mutate(granting, { onSuccess: () => setGranting(null) })}
      >
        {granting && (
          <Field label="Permissions" hint="Listed in the scope (and permissions) claim of its access tokens.">
            <CheckList
              options={options}
              value={granting.permissions}
              onChange={(permissions) => setGranting({ ...granting, permissions })}
            />
          </Field>
        )}
      </FormDialog>

      <Dialog
        open={shown !== null}
        onClose={() => setShown(null)}
        title={`Credentials for ${shown?.name ?? ""}`}
        description="Showing the secret is recorded in the audit log."
        footer={
          <>
            <Button
              variant="secondary"
              loading={rotate.isPending}
              onClick={async () => {
                const cl = (data ?? []).find((x) => x.clientId === shown?.creds.clientId);
                if (
                  cl &&
                  (await confirm({
                    title: `Replace the secret of ${cl.name}?`,
                    description:
                      cl.type === "web"
                        ? "The old secret stops working at once, for sign-in and for calls as itself, until the application is given the new one."
                        : "The old secret stops working at once: whatever uses it must be given the new one.",
                    confirmLabel: "Replace secret",
                    danger: true,
                  }))
                )
                  rotate.mutate(cl, { onSuccess: (creds) => setShown({ name: cl.name, creds }) });
              }}
            >
              Replace secret
            </Button>
            <Button onClick={() => setShown(null)}>Done</Button>
          </>
        }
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
  application: "Itself",
  delegated: "Its signed-in users",
} as const;

/**
 * What this application's clients may call on other applications: as themselves (those with a
 * secret) or for whoever is signed in to them. Asked for on the Requests page; the other
 * application's owner decides.
 */
export function ApiAccess({ app }: { app: Application }) {
  const { data: me } = useMe();
  const { data } = useGet<ApiAccessData>(`/applications/${app.key}/api-access`);
  if (!data) return null;
  const asks = me?.selfService.requests;
  return (
    <Card
      title={`Access to other applications${data.access.length ? ` · ${data.access.length}` : ""}`}
      description={
        <>
          What {app.name}'s clients may call on other applications. As itself, a client needs that application's owner
          to approve a request.
          {data.enforced
            ? " Acting for its signed-in users needs an approved request too."
            : " For its signed-in users a client may call any application, limited to what each person may do there."}
        </>
      }
      actions={
        asks && (
          <Link to="/requests" className="whitespace-nowrap text-sm font-medium text-slate-700 underline">
            Request access
          </Link>
        )
      }
      flush
    >
      <Table
        head={["Client", "Application", "Calls as", "Permissions"]}
        empty={
          <p className="px-5 py-8 text-center text-sm text-slate-500">
            No client of {app.name} has been given access to another application.
            {!asks && " Access requests are turned off in Settings."}
          </p>
        }
      >
        {data.access.map((a) => (
          <tr key={`${a.clientId} ${a.app} ${a.kind}`}>
            <Td>
              <span className="block font-medium text-slate-900">{a.client}</span>
              <span className="block font-mono text-xs text-slate-500">{a.clientId}</span>
            </Td>
            <Td>
              <span className="block text-slate-900">{a.name}</span>
              <span className="block font-mono text-xs text-slate-500">api://{a.app}</span>
            </Td>
            <Td className="text-slate-600">{CALLS_AS[a.kind]}</Td>
            <Td>
              <span className="flex flex-wrap gap-1">
                {a.permissions.map((p) => (
                  <Badge key={p}>{p}</Badge>
                ))}
              </span>
            </Td>
          </tr>
        ))}
      </Table>
    </Card>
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
      description="Clients of other applications that may call this one: as themselves, or for their signed-in users. Each was approved through an access request."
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
