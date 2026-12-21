import { createFileRoute } from "@tanstack/react-router";
import { RoleEditor } from "@/components/role-editor";
import { Guard, hasPermission } from "@/lib/me";
import { P } from "@/shared/permissions";

export const Route = createFileRoute("/roles/$roleId")({ component: RolePage });

function RolePage() {
  const { roleId } = Route.useParams();
  return (
    <Guard allowed={hasPermission(P.rolesRead)}>
      <RoleEditor roleId={roleId} />
    </Guard>
  );
}
