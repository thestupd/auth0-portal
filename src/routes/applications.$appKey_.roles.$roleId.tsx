import { createFileRoute } from "@tanstack/react-router";
import { RoleEditor } from "@/components/role-editor";
import { Guard, viewsApp } from "@/lib/me";

export const Route = createFileRoute("/applications/$appKey_/roles/$roleId")({ component: AppRolePage });

/** One of the application's own roles, for people who can see the application and for its owner. */
function AppRolePage() {
  const { appKey, roleId } = Route.useParams();
  return (
    <Guard allowed={viewsApp(appKey)}>
      <RoleEditor roleId={roleId} appKey={appKey} />
    </Guard>
  );
}
