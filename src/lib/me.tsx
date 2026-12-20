import type { ReactNode } from "react";
import { NotAllowed, PageSkeleton } from "@/components/ui";
import { type Me, useGet } from "@/lib/api";
import type { PortalPermission } from "@/shared/permissions";

/** The signed-in user's own access, shared by the navigation and pages. */
export const useMe = () => useGet<Me>("/me");

export function useCan() {
  const { data } = useMe();
  return (p: PortalPermission) => Boolean(data?.portalPermissions.includes(p));
}

/** Renders children only when `allowed(me)` holds; otherwise a "not allowed" page. */
export function Guard({ allowed, children }: { allowed: (me: Me) => boolean; children: ReactNode }) {
  const { data: me, isLoading } = useMe();
  if (isLoading || !me) return <PageSkeleton />;
  return allowed(me) ? children : <NotAllowed />;
}

export const hasPermission = (p: PortalPermission) => (me: Me) => me.portalPermissions.includes(p);

/** Owns at least one application. */
export const ownsAnApp = (me: Me) => me.ownedApps.length > 0;
/** May see this application: applications:read (or write), or its owner. */
export const viewsApp = (appKey: string) => (me: Me) =>
  me.portalPermissions.includes("applications:read") ||
  me.portalPermissions.includes("applications:write") ||
  me.ownedApps.includes(appKey);
/** May manage this application, its permissions, its roles and who gets them: applications:write, or its owner. */
export const managesApp = (appKey: string) => (me: Me) =>
  me.portalPermissions.includes("applications:write") || me.ownedApps.includes(appKey);
