import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { AppWindow, Plus } from "lucide-react";
import { useState } from "react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Field,
  FormDialog,
  Input,
  Page,
  Select,
  Table,
  Td,
} from "@/components/ui";
import { type Application, CLIENT_TYPE_LABEL, type ClientType, useAction, useGet } from "@/lib/api";
import { Guard, hasPermission, ownsAnApp, useCan, useMe } from "@/lib/me";
import { P } from "@/shared/permissions";

export const Route = createFileRoute("/applications/")({
  component: () => (
    <Guard allowed={(me) => hasPermission(P.applicationsRead)(me) || ownsAnApp(me) || me.selfService.applications}>
      <Applications />
    </Guard>
  ),
});

const blank = { key: "", name: "", launchUrl: "", createClient: true, clientType: "web" as ClientType };
const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

function Applications() {
  const can = useCan();
  const { data: me } = useMe();
  const navigate = useNavigate();
  const { data, error, isLoading } = useGet<Application[]>("/applications");
  // Without applications:write a member registers their own, where the portal's settings allow it.
  const registers = !can(P.applicationsWrite) && Boolean(me?.selfService.applications);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(blank);
  const [keyTouched, setKeyTouched] = useState(false);
  const create = useAction((api, body: object) => api<Application>("/applications", { method: "POST", body }), {
    success: (a) => `${a.name} created`,
  });
  const newButton = (can(P.applicationsWrite) || registers) && (
    <Button icon={<Plus className="h-4 w-4" />} onClick={() => setOpen(true)}>
      {registers ? "Register application" : "New application"}
    </Button>
  );

  return (
    <Page
      title="Applications"
      description={
        can(P.applicationsRead)
          ? "Each application has its own permissions. People need its access permission, through a role, to sign in to it."
          : "Applications you own. Register one to give it sign-in through the portal: you manage its permissions, its roles and who gets them."
      }
      actions={newButton}
    >
      <Card flush>
        <ErrorNote error={error} />
        <Table
          head={["Application", "Permissions", "Sign-in", ""]}
          loading={isLoading}
          empty={<EmptyState icon={<AppWindow />} title="No applications yet" action={newButton} />}
        >
          {data?.map((a) => (
            <tr key={a.key} className="hover:bg-slate-50/60">
              <Td>
                <Link to="/applications/$appKey" params={{ appKey: a.key }} className="flex items-center gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-xs font-semibold text-white">
                    {a.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span>
                    <span className="block font-medium text-slate-900">{a.name}</span>
                    <span className="block font-mono text-xs text-slate-500">{a.audience}</span>
                  </span>
                </Link>
              </Td>
              <Td className="text-slate-600">{a.permissions.length}</Td>
              <Td>
                {a.client ? <Badge tone="green">OIDC client</Badge> : <span className="text-slate-400">API only</span>}
              </Td>
              <Td className="text-right">{a.builtIn && <Badge>Built-in</Badge>}</Td>
            </tr>
          ))}
        </Table>
      </Card>

      <FormDialog
        open={open}
        onClose={() => setOpen(false)}
        title={registers ? "Register application" : "New application"}
        description={
          registers
            ? "Creates the application with an access permission and, optionally, a sign-in client. You become its owner."
            : "Creates an Auth0 API with an access permission, and optionally a sign-in client."
        }
        submitLabel="Create application"
        submitting={create.isPending}
        onSubmit={() =>
          create.mutate(
            {
              key: form.key,
              name: form.name,
              launchUrl: form.launchUrl || undefined,
              createClient: form.createClient,
              clientType: form.clientType,
            },
            {
              onSuccess: (a) => {
                setOpen(false);
                setForm(blank);
                setKeyTouched(false);
                navigate({ to: "/applications/$appKey", params: { appKey: a.key } });
              },
            },
          )
        }
      >
        <Field label="Name">
          <Input
            value={form.name}
            onChange={(e) =>
              setForm({ ...form, name: e.target.value, key: keyTouched ? form.key : slugify(e.target.value) })
            }
            placeholder="Grafana"
            required
            autoFocus
          />
        </Field>
        <Field
          label="Key"
          hint={
            <>
              Permanent. Token audience: <code className="font-mono">api://{form.key || "key"}</code>
            </>
          }
        >
          <Input
            value={form.key}
            onChange={(e) => {
              setKeyTouched(true);
              setForm({ ...form, key: slugify(e.target.value) });
            }}
            placeholder="grafana"
            required
          />
        </Field>
        <Field label="Launch URL" hint="Shown on My apps. Leave empty to hide it there.">
          <Input
            type="url"
            value={form.launchUrl}
            onChange={(e) => setForm({ ...form, launchUrl: e.target.value })}
            placeholder="https://grafana.example.com"
          />
        </Field>
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-slate-900"
            checked={form.createClient}
            onChange={(e) => setForm({ ...form, createClient: e.target.checked })}
          />
          <span>
            Create a sign-in client
            <span className="block text-xs text-slate-500">For apps where people sign in through Auth0 (OIDC).</span>
          </span>
        </label>
        {form.createClient && (
          <Field
            label="Client type"
            hint={
              form.clientType === "web"
                ? "It gets a client secret, and can also call APIs as itself."
                : "No secret (PKCE). It can act for its signed-in users, and cannot call anything as itself."
            }
          >
            <Select
              value={form.clientType}
              onChange={(e) => setForm({ ...form, clientType: e.target.value as ClientType })}
            >
              {(Object.keys(CLIENT_TYPE_LABEL) as ClientType[]).map((t) => (
                <option key={t} value={t}>
                  {CLIENT_TYPE_LABEL[t]}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </FormDialog>
    </Page>
  );
}
