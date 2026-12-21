import { Auth0Provider, useAuth0 } from "@auth0/auth0-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ClientOnly, createRootRoute, HeadContent, Link, Outlet, Scripts } from "@tanstack/react-router";
import {
  AppWindow,
  ChartColumn,
  Inbox,
  KeyRound,
  LayoutGrid,
  Loader2,
  LogOut,
  ScrollText,
  Settings,
  Users,
  UsersRound,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Toaster } from "sonner";
import { Avatar, Button, ConfirmProvider, cx } from "@/components/ui";
import type { Me } from "@/lib/api";
import { type SiteBranding, setSiteBranding, useSiteBranding } from "@/lib/branding";
import { ownsAnApp, useMe } from "@/lib/me";
import { BRANDING } from "@/shared/branding";
import { P, type PortalPermission } from "@/shared/permissions";
import { VERSION } from "@/shared/version";
import appCss from "../styles.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: BRANDING.appName },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", href: BRANDING.logoUrl },
    ],
  }),
  shellComponent: ({ children }: { children: ReactNode }) => (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  ),
  component: () => (
    <ClientOnly fallback={<Splash message="Loading" />}>
      <Providers>
        <Shell />
      </Providers>
    </ClientOnly>
  ),
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 15_000, retry: 1, refetchOnWindowFocus: false } },
});

type PublicConfig = { domain: string; clientId: string; audience: string; setup?: boolean; branding?: SiteBranding };

function Providers({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/config")
      .then((r) => r.json() as Promise<PublicConfig>)
      .then((c) => {
        setSiteBranding(c.branding);
        // A new deployment: the Worker's setup page connects it to Auth0.
        if (c.setup) window.location.replace("/setup");
        else if (c.clientId) setConfig(c);
        else setError("AUTH0_SPA_CLIENT_ID is not configured. Run `npm run bootstrap`.");
      })
      .catch((e) => setError(String(e)));
  }, []);
  if (error) return <Splash message={error} error />;
  if (!config) return <Splash message="Loading" />;
  return (
    <Auth0Provider
      domain={config.domain}
      clientId={config.clientId}
      authorizationParams={{ audience: config.audience, redirect_uri: window.location.origin }}
      cacheLocation="localstorage"
      useRefreshTokens
      onRedirectCallback={(state) => window.history.replaceState({}, "", state?.returnTo ?? "/")}
    >
      <QueryClientProvider client={queryClient}>
        <ConfirmProvider>{children}</ConfirmProvider>
        <Toaster position="bottom-right" richColors closeButton />
      </QueryClientProvider>
    </Auth0Provider>
  );
}

/** The site's logo (Settings page); decorative, the app name is always next to it or in the title. */
const Logo = ({ className }: { className: string }) => (
  <img src={useSiteBranding().logoUrl} alt="" className={cx("shrink-0 rounded-lg object-contain", className)} />
);

/** Full-screen status used while signing in or when sign-in fails. */
function Splash({ message, error, action }: { message: string; error?: boolean; action?: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
      <Logo className="h-11 w-11" />
      <p className={cx("flex items-center gap-2 text-sm", error ? "max-w-md text-red-700" : "text-slate-500")}>
        {!error && <Loader2 className="h-4 w-4 animate-spin" />}
        {message}
      </p>
      {action}
    </div>
  );
}

function Shell() {
  const { isLoading, isAuthenticated, error, loginWithRedirect, logout } = useAuth0();

  // First-party app: go straight to Auth0 instead of showing a sign-in page.
  useEffect(() => {
    if (!isLoading && !isAuthenticated && !error) {
      loginWithRedirect({ appState: { returnTo: window.location.pathname + window.location.search } });
    }
  }, [isLoading, isAuthenticated, error, loginWithRedirect]);

  if (error) {
    // e.g. access denied by the login action, or the user cancelled at Auth0. Don't loop.
    return (
      <Splash
        error
        message={error.message}
        action={
          <div className="flex gap-2">
            <Button onClick={() => loginWithRedirect()}>Try again</Button>
            <Button variant="ghost" onClick={() => logout({ logoutParams: { returnTo: window.location.origin } })}>
              Sign out
            </Button>
          </div>
        }
      />
    );
  }
  if (isLoading || !isAuthenticated) return <Splash message="Signing you in" />;

  return (
    <div className="min-h-screen lg:pl-60">
      <Sidebar />
      <main className="pb-16">
        <Outlet />
      </main>
    </div>
  );
}

/** `also`: who sees the item without the permission (group owners, application owners). */
type NavItem = {
  to: string;
  label: string;
  icon: ReactNode;
  permission?: PortalPermission;
  also?: (me: Me) => boolean;
};
const NAV: NavItem[] = [
  { to: "/", label: "My apps", icon: <LayoutGrid /> },
  { to: "/users", label: "Users", icon: <Users />, permission: P.usersRead },
  {
    to: "/groups",
    label: "Groups",
    icon: <UsersRound />,
    permission: P.groupsRead,
    also: (me) => me.groups.some((g) => g.isOwner) || me.selfService.groups,
  },
  { to: "/roles", label: "Roles", icon: <KeyRound />, permission: P.rolesRead },
  {
    to: "/applications",
    label: "Applications",
    icon: <AppWindow />,
    permission: P.applicationsRead,
    also: (me) => ownsAnApp(me) || me.selfService.applications,
  },
  // For everyone once requests are on; whoever decides them keeps it either way.
  {
    to: "/requests",
    label: "Requests",
    icon: <Inbox />,
    permission: P.rolesAssign,
    also: (me) => me.selfService.requests || ownsAnApp(me),
  },
  { to: "/dashboard", label: "Dashboard", icon: <ChartColumn />, permission: P.auditRead },
  { to: "/audit", label: "Audit log", icon: <ScrollText />, permission: P.auditRead },
  { to: "/settings", label: "Settings", icon: <Settings />, permission: P.settingsWrite },
];

function Sidebar() {
  const { logout } = useAuth0();
  const { data: me } = useMe();
  const { appName } = useSiteBranding();
  const items = NAV.filter(
    (n) => !n.permission || me?.portalPermissions.includes(n.permission) || (me && n.also?.(me)),
  );
  const link = (n: NavItem, compact = false) => (
    <Link
      key={n.to}
      to={n.to}
      activeOptions={{ exact: n.to === "/" }}
      className={cx(
        "flex items-center gap-2.5 rounded-lg text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900 [&>svg]:h-4 [&>svg]:w-4",
        compact ? "shrink-0 px-3 py-1.5" : "px-3 py-2",
      )}
      activeProps={{ className: "bg-slate-100 font-medium !text-slate-900" }}
    >
      {n.icon}
      {n.label}
    </Link>
  );

  return (
    <>
      {/* Desktop */}
      <aside className="fixed inset-y-0 left-0 hidden w-60 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex items-center gap-2 px-5 py-5">
          <Logo className="h-7 w-7" />
          <span className="font-semibold text-slate-900">{appName}</span>
        </div>
        <nav className="flex-1 space-y-0.5 px-3">{items.map((n) => link(n))}</nav>
        <p className="px-5 pb-2 text-xs text-slate-400" title="The version of this site">
          Version {VERSION}
        </p>
        {me && (
          <div className="flex items-center gap-2.5 border-t border-slate-200 px-4 py-3">
            <Avatar src={me.picture} label={me.email ?? "?"} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-900">{me.name ?? me.email}</p>
              <p className="truncate text-xs text-slate-500">{me.email}</p>
            </div>
            <button
              type="button"
              title="Sign out"
              onClick={() => logout({ logoutParams: { returnTo: window.location.origin } })}
              className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        )}
      </aside>

      {/* Mobile */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white lg:hidden">
        <div className="flex items-center justify-between px-4 py-3">
          <span className="flex items-center gap-2 font-semibold text-slate-900">
            <Logo className="h-5 w-5" /> {appName}
            <span className="text-xs font-normal text-slate-400">{VERSION}</span>
          </span>
          <button
            type="button"
            onClick={() => logout({ logoutParams: { returnTo: window.location.origin } })}
            className="text-sm text-slate-500"
          >
            Sign out
          </button>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-3 pb-2">{items.map((n) => link(n, true))}</nav>
      </header>
    </>
  );
}
