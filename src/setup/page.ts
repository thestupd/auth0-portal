/**
 * /setup: the first-run page of a deployment made with the "Deploy to Cloudflare" button.
 * Served only while the portal is not set up (see runtime.ts); afterwards it redirects to the app.
 *
 * Step 1 (no Management secrets yet): how to create the Auth0 Management application and add its
 * credentials as Worker secrets. Step 2: a form for the tenant, claims prefix and first administrator;
 * submitting it needs the Management client secret, which only someone with access to the
 * Cloudflare account could have set, so whoever finds a fresh deployment first cannot claim it.
 */
import { branding } from "../shared/branding";
import { claimNamespaceProblem } from "./auth0-setup";
import { cleanDomain, sameSecret } from "./plan";
import { gapsOf, runSetup } from "./runtime";

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

const MGMT_SCOPES = [
  "read:users update:users read:users_app_metadata update:users_app_metadata",
  "read:roles create:roles update:roles delete:roles read:role_members create:role_members delete:role_members",
  "read:resource_servers create:resource_servers update:resource_servers delete:resource_servers",
  "read:clients create:clients update:clients delete:clients read:client_keys update:client_keys",
  "read:client_grants create:client_grants update:client_grants delete:client_grants",
  "read:connections update:connections read:logs read:logs_users delete:sessions delete:refresh_tokens",
  "read:actions create:actions update:actions read:triggers update:triggers read:branding update:branding",
].join(" ");

function page(title: string, body: string, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(branding().appName)}</title><link rel="icon" href="${esc(branding().logoUrl)}">
<meta name="robots" content="noindex">
<style>
body{font:15px/1.55 system-ui,sans-serif;background:#f4f4f5;color:#18181b;margin:0;padding:32px 16px}
main{background:#fff;border:1px solid #e4e4e7;border-radius:12px;padding:32px;max-width:620px;margin:0 auto}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 8px}p,li{color:#3f3f46}.muted{color:#71717a;font-size:13px}
header{display:flex;align-items:center;gap:10px;margin-bottom:20px}header img{width:32px;height:32px;border-radius:8px}
code{background:#f4f4f5;border-radius:4px;padding:1px 5px;font-size:13px;word-break:break-word}
pre{background:#18181b;color:#f4f4f5;border-radius:8px;padding:12px;font-size:12px;white-space:pre-wrap;word-break:break-all;max-height:320px;overflow:auto}
label{display:block;font-weight:500;margin-top:16px}label span{display:block;font-weight:400;color:#71717a;font-size:13px}
input{font:inherit;width:100%;box-sizing:border-box;margin-top:6px;padding:8px 10px;border:1px solid #d4d4d8;border-radius:6px}
button,.btn{font:inherit;display:inline-block;margin-top:24px;border-radius:6px;padding:9px 18px;border:1px solid #18181b;background:#18181b;color:#fafafa;cursor:pointer;text-decoration:none}
.error{background:#fef2f2;border:1px solid #fecaca;color:#991b1b;border-radius:8px;padding:10px 12px}
.ok{background:#f0fdf4;border:1px solid #bbf7d0;color:#166534;border-radius:8px;padding:10px 12px}
</style></head><body><main><header><img src="${esc(branding().logoUrl)}" alt=""><strong>${esc(branding().appName)}</strong></header>${body}</main></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

function secretsStep(origin: string) {
  return page(
    "Set up",
    `<h1>Set up ${esc(branding().appName)}</h1>
<p>This deployment is not connected to Auth0 yet. Two steps, about five minutes.</p>
<h2>1. Create an Auth0 Management application</h2>
<ol>
<li>In your Auth0 dashboard: <strong>Applications &gt; Applications &gt; Create Application</strong>, type <strong>Machine to Machine</strong>.</li>
<li>Authorize it for the <strong>Auth0 Management API</strong> with these scopes:<pre>${MGMT_SCOPES}</pre></li>
<li>Keep its <strong>Client ID</strong> and <strong>Client Secret</strong> at hand.</li>
</ol>
<h2>2. Add them to this Worker as secrets</h2>
<ol>
<li>In the Cloudflare dashboard: <strong>Workers &amp; Pages</strong>, open this Worker, then <strong>Settings &gt; Variables and Secrets &gt; Add</strong>.</li>
<li>Add two variables of type <strong>Secret</strong>: <code>AUTH0_MGMT_CLIENT_ID</code> and <code>AUTH0_MGMT_CLIENT_SECRET</code>, and deploy.</li>
</ol>
<p class="muted">Secrets are encrypted by Cloudflare and never stored in the portal's database. Later deploys keep them.</p>
<a class="btn" href="${esc(origin)}/setup">I added them: continue</a>`,
  );
}

type Form = { domain: string; loginDomain: string; claimNamespace: string; adminEmail: string };

function formStep(origin: string, f: Form, error?: string) {
  return page(
    "Set up",
    `<h1>Connect ${esc(branding().appName)} to Auth0</h1>
<p>The portal creates what it needs in your Auth0 tenant: its API and permissions, an administrator role, its sign-in clients, a login action and a login page theme. Running this again later is safe.</p>
${error ? `<p class="error">${esc(error)}</p>` : ""}
<form method="post" action="/setup">
<label>Auth0 tenant domain<span>Settings &gt; Domain in the Auth0 dashboard, e.g. <code>acme.us.auth0.com</code>.</span>
<input name="domain" required value="${esc(f.domain)}" placeholder="acme.us.auth0.com" autocomplete="off"></label>
<label>Custom sign-in domain (optional)<span>If you set one up in Auth0 (Branding &gt; Custom Domains), e.g. <code>login.acme.com</code>.</span>
<input name="loginDomain" value="${esc(f.loginDomain)}" placeholder="login.acme.com" autocomplete="off"></label>
<label>Claims prefix<span>Apps read groups and permissions from claims named with it, e.g. <code>${esc(origin)}/groups</code>. Pick it once: changing it means updating every app.</span>
<input name="claimNamespace" required value="${esc(f.claimNamespace)}"></label>
<label>First administrator's email<span>After setup, this person signs in and presses <strong>Become administrator</strong> (offered only while nobody is administrator).</span>
<input name="adminEmail" type="email" required value="${esc(f.adminEmail)}" placeholder="you@acme.com"></label>
<label>Management client secret<span>The <code>AUTH0_MGMT_CLIENT_SECRET</code> you added to the Worker, to confirm this deployment is yours. It is only compared, not stored.</span>
<input name="secret" type="password" required autocomplete="off"></label>
<button type="submit">Set up</button>
</form>`,
    error ? 400 : 200,
  );
}

/** GET and POST /setup. `env` is the live env (runtime.ts). */
export async function setupPage(request: Request, env: Env): Promise<Response> {
  const origin = new URL(request.url).origin;
  const gaps = await gapsOf(env);
  if (!gaps.length) return Response.redirect(`${origin}/`, 303);
  if (gaps.includes("secrets")) return secretsStep(origin);

  const blank: Form = { domain: "", loginDomain: "", claimNamespace: `${origin}/`, adminEmail: "" };
  if (request.method !== "POST") return formStep(origin, blank);

  const data = await request.formData();
  const field = (k: string) => String(data.get(k) ?? "").trim();
  const f: Form = {
    domain: field("domain"),
    loginDomain: field("loginDomain"),
    claimNamespace: field("claimNamespace"),
    adminEmail: field("adminEmail"),
  };
  if (!sameSecret(field("secret"), env.AUTH0_MGMT_CLIENT_SECRET))
    return formStep(origin, f, "That is not the Management client secret this Worker holds.");
  const domain = cleanDomain(f.domain);
  if (!domain) return formStep(origin, f, "The Auth0 tenant domain is not a domain name.");
  const loginDomain = f.loginDomain ? cleanDomain(f.loginDomain) : "";
  if (loginDomain === null) return formStep(origin, f, "The custom sign-in domain is not a domain name.");
  const nsProblem = claimNamespaceProblem(f.claimNamespace);
  if (nsProblem) return formStep(origin, f, `The claims prefix ${nsProblem}.`);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.adminEmail))
    return formStep(origin, f, "The administrator's email is not an email address.");

  const log: string[] = [];
  try {
    await runSetup(
      env,
      { domain, loginDomain, claimNamespace: f.claimNamespace, adminEmail: f.adminEmail, portalUrl: origin },
      (m) => log.push(m),
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`setup failed: ${message}`);
    return formStep(
      origin,
      f,
      `Auth0 setup stopped: ${message}. Check the domain and that the Management application has every scope listed. Nothing is lost: run it again.`,
    );
  }
  return page(
    "Ready",
    `<h1>${esc(branding().appName)} is ready</h1>
<p class="ok">Connected to <code>${esc(domain)}</code>.</p>
<ol>
<li>Open the portal and sign in as <strong>${esc(f.adminEmail)}</strong>.</li>
<li>Press <strong>Become administrator</strong> on the home page.</li>
<li>Apps read <code>${esc(f.claimNamespace)}groups</code> (and <code>${esc(f.claimNamespace)}permissions</code> for apps made in the portal).</li>
</ol>
<a class="btn" href="${esc(origin)}/">Open ${esc(branding().appName)}</a>
<h2>What was set up</h2><pre>${esc(log.join("\n"))}</pre>`,
  );
}
