import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { type Db, getDb } from "../db";
import type { PortalPermission } from "../shared/permissions";
import { Auth0 } from "./auth0";
import { issuedToPortal, serviceClientId, tokenPermissions } from "./policy";

/**
 * Who is calling: a person (Auth0 user) or a service account (an Auth0 machine client using the
 * client-credentials grant; `service` set, `sub` is "<client_id>@clients", no email).
 */
export type Caller = {
  sub: string;
  email: string | null;
  permissions: Set<string>;
  service?: { clientId: string; name: string };
};

export type AppEnv = {
  Bindings: Env;
  Variables: { caller: Caller; auth0: Auth0; db: Db };
};

const jwksByDomain = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/** Verifies the Auth0 access token (audience api://iam-portal) and exposes the caller, person or service account. */
export const authenticate = createMiddleware<AppEnv>(async (c, next) => {
  const header = c.req.header("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) throw new HTTPException(401, { message: "Missing bearer token" });

  // Users sign in on the custom domain; tokens issued before the switch name the tenant domain.
  // Both are the same tenant with the same signing keys, so either issuer is accepted.
  const domain = c.env.AUTH0_LOGIN_DOMAIN;
  let jwks = jwksByDomain.get(domain);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`https://${domain}/.well-known/jwks.json`));
    jwksByDomain.set(domain, jwks);
  }
  let payload: Awaited<ReturnType<typeof jwtVerify>>["payload"];
  try {
    ({ payload } = await jwtVerify(token, jwks, {
      issuer: [...new Set([`https://${domain}/`, `https://${c.env.AUTH0_DOMAIN}/`])],
      audience: c.env.AUTH0_AUDIENCE,
    }));
  } catch {
    throw new HTTPException(401, { message: "Invalid token" });
  }
  const auth0 = new Auth0(c.env);
  const clientId = serviceClientId(payload);
  // A person's token counts only when it was issued to the portal's own app or its MCP client,
  // never to another application's sign-in client (policy.ts issuedToPortal).
  if (!clientId && !issuedToPortal(payload, [c.env.AUTH0_SPA_CLIENT_ID, c.env.AUTH0_MCP_CLIENT_ID].filter(Boolean)))
    throw new HTTPException(401, { message: "Invalid token" });
  c.set("caller", {
    sub: String(payload.sub),
    email: clientId ? null : typeof payload.email === "string" ? payload.email : null,
    permissions: new Set(tokenPermissions(payload)),
    // The name is only for the audit log; the client list is cached, so this costs little.
    service: clientId
      ? { clientId, name: (await auth0.clients()).find((x) => x.client_id === clientId)?.name ?? clientId }
      : undefined,
  });
  c.set("auth0", auth0);
  c.set("db", getDb(c.env.DB));
  await next();
});

/** Route guard: the caller must hold every listed portal permission. */
export const requirePermission = (...required: PortalPermission[]) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const have = c.get("caller").permissions;
    const missing = required.filter((p) => !have.has(p));
    if (missing.length) throw new HTTPException(403, { message: `Missing permission: ${missing.join(", ")}` });
    await next();
  });

export const can = (caller: Caller, p: PortalPermission) => caller.permissions.has(p);
