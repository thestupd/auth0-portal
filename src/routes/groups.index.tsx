import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Plus, UsersRound } from "lucide-react";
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
  SearchInput,
  Table,
  Td,
} from "@/components/ui";
import { type GroupSummary, useAction, useGet } from "@/lib/api";
import { Guard, useCan, useMe } from "@/lib/me";
import { P } from "@/shared/permissions";

export const Route = createFileRoute("/groups/")({
  component: () => (
    <Guard
      allowed={(me) =>
        me.portalPermissions.includes(P.groupsRead) || me.groups.some((g) => g.isOwner) || me.selfService.groups
      }
    >
      <Groups />
    </Guard>
  ),
});

function Groups() {
  const can = useCan();
  const { data: me } = useMe();
  const navigate = useNavigate();
  const { data, error, isLoading } = useGet<GroupSummary[]>("/groups");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", description: "" });
  const create = useAction((api, body: typeof form) => api<{ id: string }>("/groups", { method: "POST", body }), {
    success: (_, v) => `Group ${v.name} created`,
  });

  const needle = q.trim().toLowerCase();
  const shown = (data ?? []).filter((g) => `${g.name} ${g.description}`.toLowerCase().includes(needle));
  // Without groups:write a member creates their own group, where the portal's settings allow it.
  const ownGroup = !can(P.groupsWrite) && Boolean(me?.selfService.groups);
  const newButton = (can(P.groupsWrite) || ownGroup) && (
    <Button icon={<Plus className="h-4 w-4" />} onClick={() => setOpen(true)}>
      New group
    </Button>
  );

  return (
    <Page
      title="Groups"
      description={
        can(P.groupsRead)
          ? "Members of a group get all of its roles. Owners can manage members themselves."
          : ownGroup
            ? "Groups you own. You can add and remove their members, and create groups of your own."
            : "Groups you own. You can add and remove their members."
      }
      actions={newButton}
    >
      <Card flush>
        {(data?.length ?? 0) > 5 && (
          <div className="border-b border-slate-100 px-5 py-3">
            <SearchInput value={q} onChange={setQ} placeholder="Filter groups" className="max-w-sm" />
          </div>
        )}
        <ErrorNote error={error} />
        <Table
          head={["Group", "Members", "Roles", ""]}
          loading={isLoading}
          empty={
            <EmptyState
              icon={<UsersRound />}
              title={needle ? "No groups match" : "No groups yet"}
              description={needle ? undefined : "Create a group, give it roles, then add people."}
              action={!needle && newButton}
            />
          }
        >
          {shown.map((g) => (
            <tr key={g.id} className="hover:bg-slate-50/60">
              <Td>
                <Link
                  to="/groups/$groupId"
                  params={{ groupId: g.id }}
                  className="font-medium text-slate-900 hover:underline"
                >
                  {g.name}
                </Link>
                {g.description && <div className="text-xs text-slate-500">{g.description}</div>}
              </Td>
              <Td className="text-slate-600">{g.members}</Td>
              <Td className="text-slate-600">{g.roles}</Td>
              <Td className="text-right">{g.owned && <Badge tone="blue">Owner</Badge>}</Td>
            </tr>
          ))}
        </Table>
      </Card>

      <FormDialog
        open={open}
        onClose={() => setOpen(false)}
        title="New group"
        submitLabel="Create group"
        submitting={create.isPending}
        onSubmit={() =>
          create.mutate(form, {
            onSuccess: (g) => {
              setOpen(false);
              setForm({ name: "", description: "" });
              navigate({ to: "/groups/$groupId", params: { groupId: g.id } });
            },
          })
        }
      >
        <Field label="Name" hint="Lowercase letters, numbers and dashes. Sent to apps in the groups claim.">
          <Input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-") })}
            placeholder="platform-team"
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
