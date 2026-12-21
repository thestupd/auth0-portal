import { createFileRoute } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { Card, ErrorNote, Field, Input, Page, PageSkeleton, SaveBar } from "@/components/ui";
import { type BrandingValues, type PortalSettings, useAction, useGet } from "@/lib/api";
import { setSiteBranding } from "@/lib/branding";
import { Guard, hasPermission } from "@/lib/me";
import { P } from "@/shared/permissions";

export const Route = createFileRoute("/settings")({
  component: () => (
    <Guard allowed={hasPermission(P.settingsWrite)}>
      <Settings />
    </Guard>
  ),
});

type Form = Omit<PortalSettings, "brandingDefaults">;

const BRANDING_FIELDS: { key: keyof BrandingValues; label: string; hint: string; type?: string }[] = [
  {
    key: "appName",
    label: "Site name",
    hint: "In the sidebar, the browser tab, and the names of the sign-in clients.",
  },
  { key: "logoUrl", label: "Logo", hint: "Also the browser tab icon. An https:// address, or a path on this site." },
  {
    key: "orgName",
    label: "Organization",
    hint: "Who runs this site. With a name here, About, Privacy and Terms pages are served.",
  },
  { key: "ssoName", label: "Sign-in service name", hint: "What people call signing in here, on those pages." },
  { key: "supportEmail", label: "Support email", hint: "The contact shown on those pages.", type: "email" },
  {
    key: "legalUpdated",
    label: "Privacy and Terms last updated",
    hint: "A date as it should read, such as 16 December 2026.",
  },
  { key: "loginLogoUrl", label: "Login page logo", hint: "An https:// address. Empty: this site's own logo." },
  { key: "tenantLogoUrl", label: "Auth0 tenant logo", hint: "An https:// address. Empty: the login page logo." },
];

function Settings() {
  const { data, error, isLoading } = useGet<PortalSettings>("/settings");
  const [form, setForm] = useState<Form | null>(null);
  // The domains as typed; the form holds them parsed.
  const [domains, setDomains] = useState("");
  const save = useAction((api, body: Form) => api<PortalSettings>("/settings", { method: "PUT", body }), {
    success: "Settings saved",
  });

  const saved: Form | null = data ? (({ brandingDefaults: _, ...rest }) => rest)(data) : null;
  // Start from what is saved, and again after each save.
  const savedKey = JSON.stringify(saved);
  // biome-ignore lint/correctness/useExhaustiveDependencies: savedKey stands for saved
  useEffect(() => {
    setForm(saved);
    setDomains(saved?.autoActivateDomains.join(", ") ?? "");
  }, [savedKey]);

  if (error) return <ErrorNote error={error} />;
  if (isLoading || !data || !form || !saved) return <PageSkeleton />;

  const dirty = JSON.stringify(form) !== savedKey;
  const limit = (key: "applicationLimit" | "groupLimit", value: string) =>
    setForm({ ...form, [key]: Math.min(100, Math.max(1, Math.round(Number(value)) || 1)) });

  return (
    <Page title="Settings" description="How this site presents itself, and what its members may do without asking.">
      <div className="space-y-6">
        <Card
          title="Self-service"
          description="What every member may do themselves, without a portal permission. All are off until you turn them on."
        >
          <div className="space-y-6">
            <Switch
              checked={form.selfServiceApplications}
              onChange={(v) => setForm({ ...form, selfServiceApplications: v })}
              title="Members can register applications"
              hint="Anyone signed in can add an application to get sign-in for it. They become its owner: they manage its sign-in client, permissions and roles, and decide who gets those roles."
            >
              <Field label="Applications per member" hint="The most one member can own this way (1 to 100).">
                <Input
                  type="number"
                  min={1}
                  max={100}
                  className="block max-w-28"
                  value={form.applicationLimit}
                  onChange={(e) => limit("applicationLimit", e.target.value)}
                />
              </Field>
            </Switch>
            <Switch
              checked={form.selfServiceGroups}
              onChange={(v) => setForm({ ...form, selfServiceGroups: v })}
              title="Members can create groups"
              hint="Anyone signed in can create a group and becomes its owner: they manage its members, rename it and delete it. A group gives nothing until someone who may assign roles gives it one. Its name still reaches every application in its members' tokens, so applications should give access through roles, not through group names."
            >
              <Field label="Groups per member" hint="The most one member can own this way (1 to 100).">
                <Input
                  type="number"
                  min={1}
                  max={100}
                  className="block max-w-28"
                  value={form.groupLimit}
                  onChange={(e) => limit("groupLimit", e.target.value)}
                />
              </Field>
            </Switch>
            <Switch
              checked={form.accessRequests}
              onChange={(v) => setForm({ ...form, accessRequests: v })}
              title="Members can request access"
              hint="Anyone signed in can ask for a role that an application lists as requestable: for themselves, for a group they own, or for an application they manage. The application's owner approves or denies. Nothing is given without that decision."
            />
          </div>
        </Card>

        <Card
          title="Between applications"
          description="One application calling another's API. As itself (with its own client id and secret) always needs the other application's owner to approve a request."
        >
          <Switch
            checked={form.requireApiGrants}
            onChange={(v) => setForm({ ...form, requireApiGrants: v })}
            title="Acting for signed-in users needs approval"
            hint="Off, as Auth0 works by itself: any application can get a token for any other application's API for whoever is signed in to it, limited only by what that person may do there. On: only after the other application's owner approved a request, and only for the permissions approved. Applies to every application's API at once; each application keeps full use of its own. Sign-in to an application made outside the portal that asks for a portal application's API stops working until it is approved."
          />
        </Card>

        <Card
          title="Sign-in"
          description="Who may sign in once they have an account. Changes reach the sign-in service within a minute."
        >
          <Switch
            checked={form.activationRequired}
            onChange={(v) => setForm({ ...form, activationRequired: v })}
            title="New accounts need approval"
            hint="Off: anyone who can sign in is active at once. On: an account created from now on cannot sign in to anything until someone with users:write activates it under Users. Accounts that exist already keep working."
          >
            <Field
              label="Activate these email domains automatically"
              hint="Accounts with a verified email in one of these domains need no approval, such as example.com. Separate several with commas. Empty: every new account waits."
            >
              <Input
                placeholder="example.com"
                value={domains}
                onChange={(e) => {
                  setDomains(e.target.value);
                  setForm({
                    ...form,
                    autoActivateDomains: e.target.value
                      .split(/[\s,]+/)
                      .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
                      .filter(Boolean),
                  });
                }}
              />
            </Field>
          </Switch>
        </Card>

        <Card
          title="Machine tokens"
          description="Auth0 allows a limited number of machine tokens a month, shared by every application that calls as itself. The Dashboard shows how many are used."
        >
          <div className="grid gap-5 sm:grid-cols-2">
            <Field
              label="Application token lifetime (days)"
              hint="How long an access token for an application lasts, 1 to 30. Longer means callers that reuse their token need fewer; a permission taken away keeps working until the token runs out. Applies to every application, not the portal itself."
            >
              <Input
                type="number"
                min={1}
                max={30}
                className="block max-w-28"
                value={form.tokenLifetimeDays}
                onChange={(e) =>
                  setForm({
                    ...form,
                    tokenLifetimeDays: Math.min(30, Math.max(1, Math.round(Number(e.target.value)) || 1)),
                  })
                }
              />
            </Field>
            <Field
              label="Monthly machine-token quota"
              hint="What your Auth0 plan allows (1,000 on the free plan). Auth0 does not report it, so enter it here for the Dashboard."
            >
              <Input
                type="number"
                min={1}
                className="block max-w-40"
                value={form.m2mMonthlyQuota}
                onChange={(e) =>
                  setForm({ ...form, m2mMonthlyQuota: Math.max(1, Math.round(Number(e.target.value)) || 1) })
                }
              />
            </Field>
          </div>
        </Card>

        <Card
          title="Site name and branding"
          description="Leave a field empty to use the default this deployment was built with, shown in grey."
        >
          <div className="grid gap-5 sm:grid-cols-2">
            {BRANDING_FIELDS.map((f) => (
              <Field key={f.key} label={f.label} hint={f.hint}>
                <Input
                  type={f.type ?? "text"}
                  value={form.branding[f.key]}
                  placeholder={data.brandingDefaults[f.key]}
                  onChange={(e) => setForm({ ...form, branding: { ...form.branding, [f.key]: e.target.value } })}
                />
              </Field>
            ))}
          </div>
          <p className="mt-5 text-xs text-slate-500">
            A new site name or login logo is also applied to the sign-in service. That can take up to an hour.
          </p>
        </Card>

        <SaveBar
          dirty={dirty}
          saving={save.isPending}
          onDiscard={() => {
            setForm(saved);
            setDomains(saved.autoActivateDomains.join(", "));
          }}
          onSave={() =>
            save.mutate(form, {
              onSuccess: (s) =>
                setSiteBranding({
                  appName: s.branding.appName || s.brandingDefaults.appName,
                  logoUrl: s.branding.logoUrl || s.brandingDefaults.logoUrl,
                }),
            })
          }
        />
      </div>
    </Page>
  );
}

/** A setting that is on or off, with what it needs once it is on. */
function Switch({
  checked,
  onChange,
  title,
  hint,
  children,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  title: string;
  hint: string;
  children?: ReactNode;
}) {
  return (
    <div>
      <label className="flex items-start gap-3">
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4 accent-slate-900"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>
          <span className="block text-sm font-medium text-slate-900">{title}</span>
          <span className="block max-w-2xl text-xs text-slate-500">{hint}</span>
        </span>
      </label>
      {checked && children && <div className="mt-3 ml-7">{children}</div>}
    </div>
  );
}
