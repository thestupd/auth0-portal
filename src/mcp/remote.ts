/**
 * Remote MCP endpoint at /mcp (Streamable HTTP, stateless), behind OAuth 2.1.
 *
 * This Worker is the authorization server MCP clients see (discovery, dynamic registration and
 * client metadata documents, token endpoint: @cloudflare/workers-oauth-provider, state in OAUTH_KV).
 * People sign in through Auth0 with the portal's MCP client ("<APP_NAME> MCP"), which yields an access token for
 * the portal API. MCP tools call that API in-process with it, so the API's permission checks and
 * audit log apply exactly as in the web UI.
 *
 * Flow: client -> GET /oauth/authorize (consent page) -> POST (approve) -> Auth0 /authorize
 * -> GET /oauth/callback (exchange code) -> back to the client with our code -> /oauth/token.
 */

import type { ConsentDescription, OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import {
  AuthorizationError,
  authorizationErrorRedirect,
  CimdFetchError,
  OAuthError,
  OAuthProvider,
} from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import api from "../api";
import { branding } from "../shared/branding";
import { type Portal, registerTools } from "./tools";

export const MCP_PATH = "/mcp";
const AUTHORIZE = "/oauth/authorize";
const CALLBACK = "/oauth/callback";
const SCOPE = "iam";

/** What a grant carries (encrypted at rest; only the token holder can unwrap it). */
type Props = { sub: string; email: string | null; accessToken: string; refreshToken?: string; expiresAt: number };
type Auth0Tokens = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  error?: string;
  error_description?: string;
};
type McpEnv = Env & { OAUTH_PROVIDER: OAuthHelpers };

const esc = (v: string) => v.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

function claims(jwt: string): Record<string, unknown> {
  const part = jwt.split(".")[1] ?? "";
  return JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
}

async function auth0Token(env: Env, params: Record<string, string>): Promise<Auth0Tokens & { ok: boolean }> {
  const res = await fetch(`https://${env.AUTH0_LOGIN_DOMAIN}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.AUTH0_MCP_CLIENT_ID, ...params }),
  });
  return { ok: res.ok, ...((await res.json().catch(() => ({}))) as Auth0Tokens) };
}

/** MCP access tokens never outlive the Auth0 token they carry. */
const ttlFor = (expiresAt: number) => Math.max(60, Math.min(3600, Math.floor((expiresAt - Date.now()) / 1000) - 60));

// ---------- /mcp ----------

const mcpHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext & { props: Props }) {
    const { accessToken } = ctx.props;
    const origin = new URL(request.url).origin;
    const portal: Portal = async (method, path, body) => {
      const res = await api.fetch(
        new Request(`${origin}/api${path}`, {
          method,
          headers: {
            authorization: `Bearer ${accessToken}`,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        env,
        ctx,
      );
      const text = await res.text();
      const data = text ? JSON.parse(text) : null;
      if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${data?.error ?? text}`);
      return data;
    };
    const server = new McpServer({ name: "iam-portal", version: "1.0.0" });
    registerTools(server, portal);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return transport.handleRequest(request);
  },
};

// ---------- consent page and Auth0 sign-in ----------

function page(title: string, body: string, status = 200, headers = new Headers()) {
  headers.set("content-type", "text/html; charset=utf-8");
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;background:#f4f4f5;color:#18181b;display:grid;place-items:center;min-height:100vh;margin:0}
main{background:#fff;border:1px solid #e4e4e7;border-radius:12px;padding:32px;max-width:420px;margin:16px}
h1{font-size:20px;margin:0 0 12px}p{color:#3f3f46}.warn{background:#fef9c3;border-radius:6px;padding:8px 12px}
button{font:inherit;border-radius:6px;padding:8px 16px;border:1px solid #e4e4e7;background:#fff;cursor:pointer}
button.primary{background:#18181b;color:#fafafa;border-color:#18181b}.row{display:flex;gap:8px;justify-content:flex-end;margin-top:24px}
</style><main>${body}</main></html>`,
    { status, headers },
  );
}

function consentPage(d: ConsentDescription, handle: string, headers: Headers) {
  const name = esc(d.clientName || "An MCP client");
  const origin = d.clientDomain
    ? `Published by <strong>${esc(d.clientDomain)}</strong>.`
    : "This app registered itself; its name is not verified.";
  return page(
    `Allow ${d.clientName} to use ${branding().appName}?`,
    `<h1>Allow ${name} to use ${esc(branding().appName)} as you?</h1>
<p>${origin} Access will be sent to <strong>${esc(d.redirectHost)}</strong>.</p>
${d.redirectIsLoopback ? '<p class="warn">This sends access to an app on your computer. Continue only if you just started connecting from it.</p>' : ""}
<p>It can do anything your portal permissions allow, such as changing groups and roles. Every change is in the audit log under your name.</p>
<form method="post"><input type="hidden" name="handle" value="${esc(handle)}">
<div class="row"><button name="decision" value="deny">Deny</button><button class="primary" name="decision" value="approve">Continue to sign in</button></div></form>`,
    200,
    headers,
  );
}

async function s256(verifier: string) {
  return b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
}

async function authorize(request: Request, env: McpEnv) {
  const oauth = env.OAUTH_PROVIDER;
  if (request.method === "GET") {
    const req = await oauth.parseAuthRequest(request);
    const details = await oauth.describeConsent(req);
    const consent = await oauth.beginConsent(req);
    return consentPage(details, consent.handle, consent.headers);
  }
  const form = await request.formData();
  const handle = String(form.get("handle") ?? "");
  if (form.get("decision") !== "approve") {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  const approved = await oauth.approveConsent(request, handle);
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const { state, headers } = await oauth.beginUpstream(approved.request, {
    data: { verifier },
    headers: approved.headers,
  });
  const to = new URL(`https://${env.AUTH0_LOGIN_DOMAIN}/authorize`);
  to.search = new URLSearchParams({
    response_type: "code",
    client_id: env.AUTH0_MCP_CLIENT_ID,
    redirect_uri: `${new URL(request.url).origin}${CALLBACK}`,
    audience: env.AUTH0_AUDIENCE,
    scope: "openid email offline_access",
    state,
    code_challenge: await s256(verifier),
    code_challenge_method: "S256",
  }).toString();
  headers.set("location", to.toString());
  return new Response(null, { status: 302, headers });
}

async function callback(request: Request, env: McpEnv) {
  const url = new URL(request.url);
  const { request: original, data, headers } = await env.OAUTH_PROVIDER.finishUpstream<{ verifier: string }>(request);
  const code = url.searchParams.get("code");
  if (url.searchParams.get("error") || !code) {
    // e.g. the login action refused this account (blocked, no access)
    headers.set(
      "location",
      authorizationErrorRedirect(
        original,
        "access_denied",
        url.searchParams.get("error_description") ?? "Sign-in was cancelled",
      ),
    );
    return new Response(null, { status: 302, headers });
  }
  const t = await auth0Token(env, {
    grant_type: "authorization_code",
    code,
    code_verifier: data.verifier,
    redirect_uri: `${url.origin}${CALLBACK}`,
  });
  if (!t.ok)
    return page(
      "Sign-in failed",
      `<h1>Sign-in failed</h1><p>${esc(t.error_description ?? t.error ?? "Auth0 refused the code")}</p>`,
      502,
    );
  const c = claims(t.access_token);
  const props: Props = {
    sub: String(c.sub),
    email: typeof c.email === "string" ? c.email : null,
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    expiresAt: Date.now() + t.expires_in * 1000,
  };
  const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
    request: original,
    userId: props.sub,
    metadata: { email: props.email },
    scope: original.scope,
    props,
  });
  headers.set("location", redirectTo);
  return new Response(null, { status: 302, headers });
}

/** Handles the OAuth pages; anything else goes to the portal itself. */
function withAuthPages(app: { fetch: (r: Request, e: Env, c: ExecutionContext) => Promise<Response> | Response }) {
  return {
    async fetch(request: Request, env: McpEnv, ctx: ExecutionContext) {
      const path = new URL(request.url).pathname;
      if (path !== AUTHORIZE && path !== CALLBACK) return app.fetch(request, env, ctx);
      try {
        return path === AUTHORIZE ? await authorize(request, env) : await callback(request, env);
      } catch (e) {
        if (e instanceof AuthorizationError && e.redirectTo) return Response.redirect(e.redirectTo, 302);
        if (e instanceof AuthorizationError || e instanceof CimdFetchError) {
          const msg = e instanceof AuthorizationError ? e.description : "This app could not be verified.";
          return page(
            "Cannot continue",
            `<h1>Cannot continue</h1><p>${esc(msg ?? "This sign-in link is no longer valid.")}</p><p>Start connecting again from your app.</p>`,
            400,
          );
        }
        throw e;
      }
    },
  };
}

// ---------- provider ----------

const providers = new Map<string, OAuthProvider<Env>>();

/**
 * The OAuth provider for this origin (production host, or localhost in dev). Requests that are not
 * OAuth or /mcp fall through to `app`.
 */
export function mcpProvider(origin: string, app: Parameters<typeof withAuthPages>[0]) {
  let p = providers.get(origin);
  if (!p) {
    p = new OAuthProvider<Env>({
      apiRoute: MCP_PATH,
      // biome-ignore lint/suspicious/noExplicitAny: ctx.props is typed by Props above
      apiHandler: mcpHandler as any,
      // biome-ignore lint/suspicious/noExplicitAny: env gains OAUTH_PROVIDER at runtime
      defaultHandler: withAuthPages(app) as any,
      authorizeEndpoint: AUTHORIZE,
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      clientIdMetadataDocumentEnabled: true,
      scopesSupported: [SCOPE, "offline_access"],
      requiredScopes: [SCOPE],
      resourceMetadata: {
        resource: `${origin}${MCP_PATH}`,
        authorization_servers: [origin],
        resource_name: branding().appName,
      },
      accessTokenTTL: 3600,
      refreshTokenTTL: 30 * 24 * 3600,
      tokenExchangeCallback: async ({ grantType, props, env }: { grantType: string; props: Props; env: Env }) => {
        if (grantType === "authorization_code") return { accessTokenTTL: ttlFor(props.expiresAt) };
        if (grantType !== "refresh_token") return;
        if (!props.refreshToken) throw new OAuthError("invalid_grant", { description: "Sign in again" });
        const t = await auth0Token(env, { grant_type: "refresh_token", refresh_token: props.refreshToken });
        if (!t.ok) {
          if (t.error === "invalid_grant" || t.error === "access_denied" || t.error === "unauthorized")
            throw new OAuthError("invalid_grant", { description: t.error_description ?? "Sign in again" });
          throw new OAuthError("temporarily_unavailable", { description: "Auth0 is unavailable", statusCode: 503 });
        }
        const next: Props = {
          ...props,
          accessToken: t.access_token,
          refreshToken: t.refresh_token ?? props.refreshToken,
          expiresAt: Date.now() + t.expires_in * 1000,
        };
        return { newProps: next, accessTokenProps: next, accessTokenTTL: ttlFor(next.expiresAt) };
      },
    });
    providers.set(origin, p);
  }
  return p;
}
