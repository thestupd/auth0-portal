import { createFileRoute } from "@tanstack/react-router";
import { Check, Inbox, Plus, X } from "lucide-react";
import { useState } from "react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  ExpiryInput,
  endOfDay,
  Field,
  FormDialog,
  Input,
  Page,
  PageSkeleton,
  Select,
  Table,
  Td,
  Textarea,
  timeAgo,
  useConfirm,
} from "@/components/ui";
import {
  type AccessRequest,
  type AccessRequests,
  type AppClient,
  type Application,
  CLIENT_TYPE_SHORT,
  clientHasSecret,
  type RequestCatalog,
  useAction,
  useGet,
} from "@/lib/api";
import { useCan, useMe } from "@/lib/me";
import { P } from "@/shared/permissions";

export const Route = createFileRoute("/requests")({ component: Requests });

const TONE = { pending: "amber", approved: "green", denied: "red", cancelled: "slate" } as const;
const KIND = {
  user: "Person",
  group: "Group",
  service: "Client, as itself",
  application: "Client, as itself",
  delegated: "Client, for its signed-in users",
} as const;
const forApp = (kind: AccessRequest["kind"]) => kind === "service" || kind === "application" || kind === "delegated";

const blank = {
  kind: "user" as AccessRequest["kind"],
  app: "",
  roleId: "",
  reason: "",
  end: "",
  groupId: "",
  fromApp: "",
  clientId: "",
};

function Requests() {
  const can = useCan();
  const confirm = useConfirm();
  const { data: me } = useMe();
  const { data, error, isLoading } = useGet<AccessRequests>("/requests");
  const [form, setForm] = useState<typeof blank | null>(null);
  const [deciding, setDeciding] = useState<{ request: AccessRequest; approve: boolean; note: string } | null>(null);

  const catalog = useGet<RequestCatalog>(form ? "/requests/catalog" : null);
  // A service account is asked for by whoever manages its application.
  const managesAll = can(P.applicationsWrite) && can(P.rolesAssign);
  const everyApp = useGet<Application[]>(form && forApp(form.kind) && managesAll ? "/applications" : null);
  const fromApps = managesAll ? (everyApp.data ?? []).map((a) => a.key) : (me?.ownedApps ?? []);
  const clients = useGet<AppClient[]>(
    form && forApp(form.kind) && form.fromApp ? `/applications/${form.fromApp}/clients` : null,
  );
  // As itself needs a secret; acting for signed-in users needs somewhere to sign in.
  const usable = (clients.data ?? []).filter((cl) =>
    form?.kind === "delegated" ? cl.type !== "machine" : clientHasSecret(cl.type),
  );
  const ownGroups = (me?.groups ?? []).filter((g) => g.isOwner);

  const ask = useAction((api, body: object) => api("/requests", { method: "POST", body }), {
    success: "Request sent",
  });
  const decide = useAction(
    (api, v: { id: string; approve: boolean; note: string }) =>
      api(`/requests/${v.id}/${v.approve ? "approve" : "deny"}`, { method: "POST", body: { note: v.note } }),
    { success: (_, v) => (v.approve ? "Request approved" : "Request denied") },
  );
  const cancel = useAction((api, id: string) => api(`/requests/${id}`, { method: "DELETE" }), {
    success: "Request cancelled",
  });

  if (isLoading) return <PageSkeleton />;
  if (!data)
    return (
      <Page title="Requests">
        <ErrorNote error={error} />
      </Page>
    );

  const roles = catalog.data?.find((a) => a.key === form?.app)?.roles ?? [];
  const ready =
    form &&
    form.roleId &&
    form.reason.trim() &&
    (form.kind === "user" || (form.kind === "group" ? form.groupId : form.clientId));
  const askButton = data.enabled && (
    <Button icon={<Plus className="h-4 w-4" />} onClick={() => setForm(blank)}>
      Request access
    </Button>
  );
  const subject = (r: AccessRequest) => (
    <>
      <span className="block font-medium text-slate-900">{r.subjectLabel}</span>
      <span className="block text-xs text-slate-500">
        {KIND[r.kind]}
        {r.subjectApp && ` of ${r.subjectApp}`}
        {r.expiresAt && ` · until ${new Date(r.expiresAt).toLocaleDateString()}`}
      </span>
    </>
  );
  const role = (r: AccessRequest) => (
    <>
      <span className="block text-slate-900">{r.roleName}</span>
      <span className="block font-mono text-xs text-slate-500">{r.appKey}</span>
    </>
  );

  return (
    <Page
      title="Requests"
      description={
        data.enabled
          ? "Ask an application for one of its roles. Its owner approves or denies."
          : "Access requests are turned off. Requests made before stay listed here."
      }
      actions={askButton}
    >
      <div className="space-y-6">
        {data.inbox.length > 0 && (
          <Card
            title={`Waiting for you · ${data.inbox.length}`}
            description="Requests for roles you may give. Approving gives the role as asked."
            flush
          >
            <Table head={["For", "Role", "Reason", "Asked", ""]}>
              {data.inbox.map((r) => (
                <tr key={r.id}>
                  <Td>{subject(r)}</Td>
                  <Td>{role(r)}</Td>
                  <Td className="max-w-xs text-slate-600">{r.reason}</Td>
                  <Td className="text-slate-500">
                    <span className="block">{timeAgo(r.createdAt)}</span>
                    <span className="block text-xs">{r.requesterEmail}</span>
                  </Td>
                  <Td className="text-right whitespace-nowrap">
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Check className="h-3.5 w-3.5" />}
                      onClick={() => setDeciding({ request: r, approve: true, note: "" })}
                    >
                      Approve
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-red-700"
                      icon={<X className="h-3.5 w-3.5" />}
                      onClick={() => setDeciding({ request: r, approve: false, note: "" })}
                    >
                      Deny
                    </Button>
                  </Td>
                </tr>
              ))}
            </Table>
          </Card>
        )}

        <Card title="My requests" flush>
          <Table
            head={["For", "Role", "Status", "Asked", ""]}
            empty={
              <EmptyState
                icon={<Inbox />}
                title="You have not asked for anything"
                description={data.enabled ? "Ask for a role an application offers." : undefined}
                action={askButton}
              />
            }
          >
            {data.mine.map((r) => (
              <tr key={r.id}>
                <Td>{subject(r)}</Td>
                <Td>{role(r)}</Td>
                <Td>
                  <Badge tone={TONE[r.status]}>{r.status}</Badge>
                  {r.decidedBy && r.status !== "cancelled" && (
                    <span className="mt-1 block text-xs text-slate-500">
                      by {r.decidedBy}
                      {r.note && `: ${r.note}`}
                    </span>
                  )}
                </Td>
                <Td className="text-slate-500">{timeAgo(r.createdAt)}</Td>
                <Td className="text-right">
                  {r.status === "pending" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        if (
                          await confirm({
                            title: `Cancel your request for ${r.roleName}?`,
                            confirmLabel: "Cancel request",
                          })
                        )
                          cancel.mutate(r.id);
                      }}
                    >
                      Cancel
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>

      <FormDialog
        open={form !== null}
        onClose={() => setForm(null)}
        title="Request access"
        description="The application's owner sees your reason and decides."
        submitLabel="Send request"
        submitting={ask.isPending}
        submitDisabled={!ready}
        onSubmit={() => {
          if (!form) return;
          ask.mutate(
            {
              kind: form.kind,
              roleId: form.roleId,
              reason: form.reason.trim(),
              ...(form.kind === "user" ? { expiresAt: endOfDay(form.end) } : {}),
              ...(form.kind === "group" ? { groupId: form.groupId } : {}),
              ...(forApp(form.kind) ? { app: form.fromApp, clientId: form.clientId } : {}),
            },
            { onSuccess: () => setForm(null) },
          );
        }}
      >
        {form && (
          <>
            <ErrorNote error={catalog.error} />
            <Field label="For">
              <Select
                value={form.kind}
                onChange={(e) => setForm({ ...form, kind: e.target.value as AccessRequest["kind"], clientId: "" })}
              >
                <option value="user">Me</option>
                {ownGroups.length > 0 && <option value="group">A group I own</option>}
                {(managesAll || (me?.ownedApps.length ?? 0) > 0) && (
                  <>
                    <option value="application">A client of my application, as itself</option>
                    {me?.selfService.apiGrants && (
                      <option value="delegated">A client of my application, for its signed-in users</option>
                    )}
                  </>
                )}
              </Select>
            </Field>
            {form.kind === "group" && (
              <Field label="Group" hint="Every member gets the role.">
                <Select value={form.groupId} onChange={(e) => setForm({ ...form, groupId: e.target.value })}>
                  <option value="">Choose a group</option>
                  {ownGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {forApp(form.kind) && (
              <>
                <Field
                  label="My application"
                  hint={
                    form.kind === "application"
                      ? "It calls with its own client id and secret, and gets the permissions the role holds when the request is approved. These are machine tokens."
                      : form.kind === "delegated"
                        ? "It calls for whoever is signed in to it: never more than the role's permissions, and never more than that person holds."
                        : undefined
                  }
                >
                  <Select
                    value={form.fromApp}
                    onChange={(e) => setForm({ ...form, fromApp: e.target.value, clientId: "" })}
                  >
                    <option value="">Choose an application</option>
                    {fromApps.map((k) => (
                      <option key={k} value={k}>
                        {k}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="Client"
                  hint={
                    form.fromApp && !clients.isLoading && !usable.length
                      ? form.kind === "delegated"
                        ? "This application has no client people sign in through."
                        : "This application has no client with a secret. Add a machine or web client on its page."
                      : undefined
                  }
                >
                  <Select value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })}>
                    <option value="">{form.fromApp ? "Choose a client" : "Choose an application first"}</option>
                    {usable.map((cl) => (
                      <option key={cl.clientId} value={cl.clientId}>
                        {cl.name} ({CLIENT_TYPE_SHORT[cl.type]})
                      </option>
                    ))}
                  </Select>
                </Field>
              </>
            )}
            <Field label={forApp(form.kind) ? "Application to call" : "Application"}>
              <Select value={form.app} onChange={(e) => setForm({ ...form, app: e.target.value, roleId: "" })}>
                <option value="">
                  {catalog.isLoading
                    ? "Loading"
                    : catalog.data?.length
                      ? "Choose an application"
                      : "No application offers a role yet"}
                </option>
                {(catalog.data ?? [])
                  .filter((a) => !forApp(form.kind) || a.key !== form.fromApp)
                  .map((a) => (
                    <option key={a.key} value={a.key}>
                      {a.name}
                    </option>
                  ))}
              </Select>
            </Field>
            <Field label="Role" hint={roles.find((r) => r.id === form.roleId)?.description}>
              <Select value={form.roleId} onChange={(e) => setForm({ ...form, roleId: e.target.value })}>
                <option value="">{form.app ? "Choose a role" : "Choose an application first"}</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </Field>
            {form.kind === "user" && (
              <Field label="Until" hint="Optional. The role ends by itself after this day.">
                <ExpiryInput value={form.end} onChange={(end) => setForm({ ...form, end })} />
              </Field>
            )}
            <Field label="Reason">
              <Textarea
                rows={3}
                maxLength={500}
                value={form.reason}
                onChange={(e) => setForm({ ...form, reason: e.target.value })}
              />
            </Field>
          </>
        )}
      </FormDialog>

      <FormDialog
        open={deciding !== null}
        onClose={() => setDeciding(null)}
        title={deciding?.approve ? "Approve request" : "Deny request"}
        description={
          deciding &&
          `${deciding.request.roleName} of ${deciding.request.appKey} for ${deciding.request.subjectLabel} (${KIND[deciding.request.kind].toLowerCase()}), asked by ${deciding.request.requesterEmail ?? "a service account"}.`
        }
        submitLabel={deciding?.approve ? "Approve" : "Deny"}
        submitting={decide.isPending}
        onSubmit={() =>
          deciding &&
          decide.mutate(
            { id: deciding.request.id, approve: deciding.approve, note: deciding.note.trim() },
            { onSuccess: () => setDeciding(null) },
          )
        }
      >
        {deciding && (
          <Field label="Note" hint="Optional. The requester sees it.">
            <Input
              maxLength={500}
              value={deciding.note}
              onChange={(e) => setDeciding({ ...deciding, note: e.target.value })}
            />
          </Field>
        )}
      </FormDialog>
    </Page>
  );
}
