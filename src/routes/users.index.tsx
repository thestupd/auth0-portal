import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Users } from "lucide-react";
import { useEffect, useState } from "react";
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Page,
  SearchInput,
  Table,
  Td,
  timeAgo,
} from "@/components/ui";
import { type UserSummary, useGet } from "@/lib/api";
import { Guard, hasPermission } from "@/lib/me";
import { P } from "@/shared/permissions";

export const Route = createFileRoute("/users/")({
  component: () => (
    <Guard allowed={hasPermission(P.usersRead)}>
      <UsersPage />
    </Guard>
  ),
});

const PAGE = 50;

function UsersPage() {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [page, setPage] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(q);
      setPage(0);
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  const [waiting, setWaiting] = useState(false);
  const { data, error, isLoading } = useGet<{ total: number; activationRequired: boolean; users: UserSummary[] }>(
    `/users?q=${encodeURIComponent(debounced)}&page=${page}${waiting ? "&pending=1" : ""}`,
  );
  const pages = data ? Math.ceil(data.total / PAGE) : 0;

  return (
    <Page
      title="Users"
      description="People appear here after they sign in once. Grant access through groups where possible."
    >
      <Card flush>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3">
          <SearchInput value={q} onChange={setQ} placeholder="Search by email or name" className="w-full max-w-sm" />
          <div className="flex items-center gap-4">
            {data?.activationRequired && (
              <label className="flex items-center gap-2 text-sm text-slate-600">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-slate-900"
                  checked={waiting}
                  onChange={(e) => {
                    setWaiting(e.target.checked);
                    setPage(0);
                  }}
                />
                Waiting for approval
              </label>
            )}
            {data && <span className="text-sm text-slate-500">{data.total} users</span>}
          </div>
        </div>
        <ErrorNote error={error} />
        <Table
          head={["User", "Groups", "Last sign-in", ""]}
          loading={isLoading}
          empty={<EmptyState icon={<Users />} title={debounced ? "No users match" : "No users yet"} />}
        >
          {data?.users.map((u) => (
            <tr key={u.userId} className="hover:bg-slate-50/60">
              <Td>
                <Link to="/users/$userId" params={{ userId: u.userId }} className="flex items-center gap-3">
                  <Avatar src={u.picture} label={u.email ?? u.userId} />
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-slate-900">{u.name ?? u.email}</span>
                    <span className="block truncate text-xs text-slate-500">{u.email}</span>
                  </span>
                </Link>
              </Td>
              <Td>
                <div className="flex flex-wrap gap-1">
                  {u.groups.length ? (
                    u.groups.map((g) => <Badge key={g}>{g}</Badge>)
                  ) : (
                    <span className="text-slate-400">—</span>
                  )}
                </div>
              </Td>
              <Td className="whitespace-nowrap text-slate-500">{timeAgo(u.lastLogin)}</Td>
              <Td className="space-x-1 text-right whitespace-nowrap">
                {u.activation === "pending" && <Badge tone="amber">Waiting for approval</Badge>}
                {u.activation === "deactivated" && <Badge>Deactivated</Badge>}
                {u.blocked && <Badge tone="red">Blocked</Badge>}
              </Td>
            </tr>
          ))}
        </Table>
        {pages > 1 && (
          <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-5 py-3 text-sm text-slate-500">
            <span>
              Page {page + 1} of {pages}
            </span>
            <Button
              size="sm"
              variant="secondary"
              icon={<ChevronLeft className="h-4 w-4" />}
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            />
            <Button
              size="sm"
              variant="secondary"
              icon={<ChevronRight className="h-4 w-4" />}
              disabled={page + 1 >= pages}
              onClick={() => setPage(page + 1)}
            />
          </div>
        )}
      </Card>
    </Page>
  );
}
