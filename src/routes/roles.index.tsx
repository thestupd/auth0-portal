import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { KeyRound, Plus } from "lucide-react";
import { useState } from "react";
import {
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Field,
  FormDialog,
  Input,
  Page,
  SearchInput,
  Table,
  Td,
} from "@/components/ui";
import { type RoleSummary, useAction, useGet } from "@/lib/api";
import { Guard, hasPermission, useCan } from "@/lib/me";
import { P } from "@/shared/permissions";

export const Route = createFileRoute("/roles/")({
  component: () => (
    <Guard allowed={hasPermission(P.rolesRead)}>
      <Roles />
    </Guard>
  ),
});

function Roles() {
  const can = useCan();
  const navigate = useNavigate();
  const { data, error, isLoading } = useGet<RoleSummary[]>("/roles");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", description: "" });
  const create = useAction((api, body: typeof form) => api<{ id: string }>("/roles", { method: "POST", body }), {
    success: (_, v) => `Role ${v.name} created`,
  });

  const needle = q.trim().toLowerCase();
  const shown = (data ?? []).filter((r) => `${r.name} ${r.description}`.toLowerCase().includes(needle));
  const newButton = can(P.rolesWrite) && (
    <Button icon={<Plus className="h-4 w-4" />} onClick={() => setOpen(true)}>
      New role
    </Button>
  );

  return (
    <Page
      title="Roles"
      description="A role is a named set of permissions. An application's own roles are managed by its owner; combination roles can mix applications. Give roles to groups, or to users directly."
      actions={newButton}
    >
      <Card flush>
        {(data?.length ?? 0) > 5 && (
          <div className="border-b border-slate-100 px-5 py-3">
            <SearchInput value={q} onChange={setQ} placeholder="Filter roles" className="max-w-sm" />
          </div>
        )}
        <ErrorNote error={error} />
        <Table
          head={["Role", "Application", "Groups", "Direct users"]}
          loading={isLoading}
          empty={
            <EmptyState
              icon={<KeyRound />}
              title={needle ? "No roles match" : "No roles yet"}
              description={needle ? undefined : "Create a role, then choose its permissions."}
              action={!needle && newButton}
            />
          }
        >
          {shown.map((r) => (
            <tr key={r.id} className="hover:bg-slate-50/60">
              <Td>
                <Link
                  to="/roles/$roleId"
                  params={{ roleId: r.id }}
                  className="font-medium text-slate-900 hover:underline"
                >
                  {r.name}
                </Link>
                {r.description && <div className="text-xs text-slate-500">{r.description}</div>}
              </Td>
              <Td className="text-slate-600">
                {r.app ? (
                  <span className="font-mono text-xs">{r.app}</span>
                ) : (
                  <span className="text-slate-400">Combination</span>
                )}
              </Td>
              <Td className="text-slate-600">{r.groups}</Td>
              <Td className="text-slate-600">{r.directUsers}</Td>
            </tr>
          ))}
        </Table>
      </Card>

      <FormDialog
        open={open}
        onClose={() => setOpen(false)}
        title="New role"
        description="You'll choose its permissions next."
        submitLabel="Create role"
        submitting={create.isPending}
        onSubmit={() =>
          create.mutate(form, {
            onSuccess: (r) => {
              setOpen(false);
              setForm({ name: "", description: "" });
              navigate({ to: "/roles/$roleId", params: { roleId: r.id } });
            },
          })
        }
      >
        <Field label="Name">
          <Input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="Grafana Viewer"
            required
            autoFocus
          />
        </Field>
        <Field label="Description">
          <Input
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="Optional"
          />
        </Field>
      </FormDialog>
    </Page>
  );
}
