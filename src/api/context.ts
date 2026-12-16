import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { type Db, getDb } from "../db";
import type { PortalPermission } from "../shared/permissions";
import { Auth0 } from "./auth0";

export type Caller = { sub: string; email: string | null; permissions: Set<string> };

export type AppEnv = {
  Bindings: Env;
  Variables: { caller: Caller; auth0: Auth0; db: Db };
};

const jwksByDomain = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/** Verifies the Auth0 access token (audience api://iam-portal) and exposes the caller. */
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
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: [...new Set([`https://${domain}/`, `https://${c.env.AUTH0_DOMAIN}/`])],
      audience: c.env.AUTH0_AUDIENCE,
    });
    c.set("caller", {
      sub: String(payload.sub),
      email: typeof payload.email === "string" ? payload.email : null,
      permissions: new Set(Array.isArray(payload.permissions) ? (payload.permissions as string[]) : []),
    });
  } catch {
    throw new HTTPException(401, { message: "Invalid token" });
  }
  c.set("auth0", new Auth0(c.env));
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
