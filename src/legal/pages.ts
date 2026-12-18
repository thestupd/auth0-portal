/**
 * Public About, Privacy and Terms pages (/about, /privacy, /terms), served by the Worker without
 * sign-in. Identity providers such as Google ask for these links on the OAuth consent screen.
 *
 * They are filled in from the branding settings (src/shared/branding.ts) and only served when
 * ORG_NAME is set. The text describes how this software works (Auth0 for sign-in, Cloudflare for
 * hosting, Google as the usual identity provider); it is a starting point, not legal advice. Have
 * it reviewed for your organization, and edit this file if your deployment differs.
 */
import type { Branding } from "../shared/branding";

export const LEGAL_PATHS = ["/about", "/privacy", "/terms"] as const;
export type LegalPath = (typeof LEGAL_PATHS)[number];

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/** Where the pages point: the portal's own host and the Auth0 domain people sign in on. */
export type LegalContext = { branding: Branding; portalHost: string; loginHost: string };

export function renderLegal(path: LegalPath, ctx: LegalContext): string | null {
  const b = ctx.branding;
  if (!b.orgName) return null;
  const org = esc(b.orgName);
  const sso = esc(b.ssoName);
  const app = esc(b.appName);
  const login = `<code>${esc(ctx.loginHost)}</code>`;
  const portal = `<code>${esc(ctx.portalHost)}</code>`;
  const mail = b.supportEmail
    ? `<a href="mailto:${esc(b.supportEmail)}">${esc(b.supportEmail)}</a>`
    : "your administrator";
  const updated = b.legalUpdated ? `<p class="muted">Last updated ${esc(b.legalUpdated)}</p>` : "";
  const v = { org, sso, app, login, portal, mail, updated };

  const page = {
    "/about": {
      title: sso,
      description: `${sso} is the single sign-on service for ${org}'s internal tools.`,
      body: about(v),
    },
    "/privacy": {
      title: `Privacy policy · ${sso}`,
      description: `How ${sso} collects, uses and protects your data.`,
      body: privacy(v),
    },
    "/terms": { title: `Terms of service · ${sso}`, description: `Terms for using ${sso}.`, body: terms(v) },
  }[path];

  const footerMail = b.supportEmail ? mail : "";
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="${esc(b.logoUrl)}"><link rel="stylesheet" href="/legal.css">
<title>${page.title}</title><meta name="description" content="${page.description}"></head>
<body><main><header><img src="${esc(b.logoUrl)}" alt=""><a href="/about">${sso}</a></header>
${page.body}
<footer><a href="/about">About</a><a href="/privacy">Privacy policy</a><a href="/terms">Terms of service</a>${footerMail}</footer></main></body></html>`;
}

type Vars = Record<"org" | "sso" | "app" | "login" | "portal" | "mail" | "updated", string>;

const about = ({ org, sso, app, login, portal }: Vars) => `<h1>Single sign-on for ${org}'s internal tools</h1>
<p class="lead">${sso} lets members of ${org} sign in once to the internal tools they have been given access to.</p>
<a class="btn" href="/">Open ${app}</a>
<h2>What it does</h2>
<ul>
<li><strong>Sign-in.</strong> You sign in at ${login}, for example with your Google account. ${sso} confirms who you are and passes that to the tool you are opening.</li>
<li><strong>Access control.</strong> Administrators use ${app} (${portal}) to decide who may use which tool, through groups and roles. A tool only lets you in if you have been given access to it.</li>
</ul>
<h2>Who it is for</h2>
<p>${sso} is a private service for people invited by a ${org} administrator. It is not open for public sign-up; signing in without an invitation gives no access to any tool.</p>
<h2>Your data</h2>
<p>${sso} asks your identity provider only for your name, email address and profile picture, and uses them only to sign you in and show who you are. Read the <a href="/privacy">privacy policy</a> for details.</p>`;

const privacy = ({ org, sso, app, login, portal, mail, updated }: Vars) => `<h1>Privacy policy</h1>
${updated}
<p>This policy explains what data ${sso} collects when you sign in, why, and what you can do about it. ${sso} (${login}) and ${app} (${portal}) are run by ${org} ("we"). Contact: ${mail}.</p>
<h2>Data we collect</h2>
<p>When you sign in with Google (or another identity provider), we receive from it, with your permission:</p>
<ul><li>your name,</li><li>your email address and whether it has been verified,</li><li>your profile picture URL,</li><li>your account identifier at that provider.</li></ul>
<p>We request only the <code>openid</code>, <code>email</code> and <code>profile</code> scopes. We do not access your mail, files, calendar, contacts or any other data.</p>
<p>We also record:</p>
<ul>
<li><strong>Access data:</strong> the groups and roles an administrator gives you, and which tools you may use.</li>
<li><strong>Sign-in records:</strong> when you signed in, to which tool, whether it succeeded, your IP address and browser, kept for security.</li>
<li><strong>Audit log:</strong> changes administrators make to access, including who made them.</li>
</ul>
<h2>How we use it</h2>
<ul><li>to identify you and sign you in to ${org}'s tools,</li><li>to decide which tools you may use,</li><li>to show your name and picture to you and to administrators in ${app},</li><li>to detect misuse and investigate security incidents.</li></ul>
<p>We do not use your data for advertising, do not sell it, and do not use it to train AI or machine-learning models.</p>
<h2>Google API Services</h2>
<p>${sso}'s use and transfer of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>
<h2>Who we share it with</h2>
<p>We share your data only with the service providers that run ${sso}, and only as needed to run it:</p>
<ul>
<li><strong>Auth0 (Okta)</strong> runs the sign-in service and stores your account.</li>
<li><strong>Cloudflare</strong> hosts ${app} and its database.</li>
<li><strong>The tool you sign in to</strong> receives your name, email, and the groups, roles and permissions it needs to apply your access.</li>
</ul>
<p>We disclose data to others only if the law requires it.</p>
<h2>How long we keep it</h2>
<ul><li>Your account and access data: while you have access to any of ${org}'s tools, and up to 30 days after it is removed.</li><li>Sign-in records: as long as Auth0 keeps them for our plan (typically up to 30 days).</li><li>Audit log: up to 1 year.</li></ul>
<h2>Security</h2>
<p>All traffic uses HTTPS. Sign-in tokens are signed with RS256 and short-lived. Access to administration is limited to ${org} administrators and every change is logged.</p>
<h2>Your choices and rights</h2>
<ul>
<li><strong>See or correct your data:</strong> your profile comes from your identity provider; change it there. Ask us for a copy of what we hold: ${mail}.</li>
<li><strong>Delete your data:</strong> contact ${mail} and we will delete your account within 30 days. You will lose access to ${org}'s tools.</li>
<li><strong>Withdraw Google access:</strong> remove ${sso} at <a href="https://myaccount.google.com/connections">myaccount.google.com/connections</a> at any time.</li>
</ul>
<h2>Children</h2>
<p>${sso} is for members of ${org} only and is not directed at children under 16.</p>
<h2>Changes</h2>
<p>We will update the date above when this policy changes, and tell active users about any significant change.</p>`;

const terms = ({ org, sso, app, mail, updated }: Vars) => `<h1>Terms of service</h1>
${updated}
<p>${sso} and ${app} are private tools for people invited by ${org}. By signing in you agree to these terms.</p>
<h2>Use</h2>
<ul>
<li>Use ${sso} only to reach the ${org} tools you have been given access to, and only for ${org} work.</li>
<li>Keep your account secure. Do not share access or try to reach tools or data you were not given.</li>
<li>We may change or remove your access at any time, for example when you leave a project.</li>
</ul>
<h2>Service</h2>
<p>The service is provided as is, without guarantees of availability. We may change or stop it at any time.</p>
<h2>Privacy</h2>
<p>How we handle your data is described in the <a href="/privacy">privacy policy</a>.</p>
<h2>Contact</h2>
<p>${mail}</p>`;
