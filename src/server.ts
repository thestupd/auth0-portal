/**
 * Worker entry: `/api/*` goes to Hono; /about, /privacy and /terms are the public pages
 * (src/legal/pages.ts, when ORG_NAME is set); everything else goes to TanStack Start
 * (which serves the single-page app shell). With AUTH0_MCP_CLIENT_ID set, the remote MCP
 * endpoint (/mcp) and its OAuth routes are served too (src/mcp/remote.ts).
 * Cron triggers run src/api/jobs.ts.
 *
 * Every request and cron run first gets the live env (src/setup/runtime.ts): database migrated,
 * settings from the setup page filled in. Until the portal is set up, /setup walks through it.
 */
import { createServerEntry, createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";
import api from "./api";
import { runScheduled } from "./api/jobs";
import { LEGAL_PATHS, type LegalPath, renderLegal } from "./legal/pages";
import { mcpProvider } from "./mcp/remote";
import { secured } from "./security-headers";
import { setupPage } from "./setup/page";
import { liveEnv, reapplyIfStale } from "./setup/runtime";
import { branding } from "./shared/branding";

const start = createServerEntry({ fetch: createStartHandler(defaultStreamHandler) });

const routes = {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/setup") return setupPage(request, env);
    if (url.pathname.startsWith("/api/")) return api.fetch(request, env, ctx);
    if ((LEGAL_PATHS as readonly string[]).includes(url.pathname)) {
      const html = renderLegal(url.pathname as LegalPath, {
        branding: branding(),
        portalHost: url.host,
        loginHost: env.AUTH0_LOGIN_DOMAIN,
      });
      if (html)
        return new Response(html, {
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" },
        });
    }
    return start.fetch(request);
  },
};

/** Everything the Worker serves itself, with security headers (src/security-headers.ts). */
const app = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return secured(await routes.fetch(request, env, ctx), {
      loginDomain: env.AUTH0_LOGIN_DOMAIN,
      https: new URL(request.url).protocol === "https:",
      dev: import.meta.env.DEV,
    });
  },
};

export default {
  async fetch(request: Request, rawEnv: Env, ctx: ExecutionContext) {
    const env = await liveEnv(rawEnv);
    if (!env.AUTH0_MCP_CLIENT_ID) return app.fetch(request, env, ctx);
    return mcpProvider(new URL(request.url).origin, app).fetch(request, env, ctx);
  },
  scheduled(controller: ScheduledController, rawEnv: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      (async () => {
        const env = await liveEnv(rawEnv);
        if (!env.AUTH0_DOMAIN || !env.AUTH0_MGMT_CLIENT_ID) return; // not set up yet
        await reapplyIfStale(env).catch((e) => console.error(`Auth0 setup re-apply failed: ${e}`));
        await runScheduled(env, controller.cron);
      })(),
    );
  },
};
