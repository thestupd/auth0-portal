/**
 * Worker entry: `/api/*` goes to Hono; /about, /privacy and /terms are the public pages
 * (src/legal/pages.ts, when ORG_NAME is set); everything else goes to TanStack Start
 * (which serves the single-page app shell). With AUTH0_MCP_CLIENT_ID set, the remote MCP
 * endpoint (/mcp) and its OAuth routes are served too (src/mcp/remote.ts).
 * Cron triggers run src/api/jobs.ts.
 */
import { createServerEntry, createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";
import api from "./api";
import { runScheduled } from "./api/jobs";
import { LEGAL_PATHS, type LegalPath, renderLegal } from "./legal/pages";
import { mcpProvider } from "./mcp/remote";
import { BRANDING } from "./shared/branding";

const start = createServerEntry({ fetch: createStartHandler(defaultStreamHandler) });

const app = {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) return api.fetch(request, env, ctx);
    if ((LEGAL_PATHS as readonly string[]).includes(url.pathname)) {
      const html = renderLegal(url.pathname as LegalPath, {
        branding: BRANDING,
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

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    if (!env.AUTH0_MCP_CLIENT_ID) return app.fetch(request, env, ctx);
    return mcpProvider(new URL(request.url).origin, app).fetch(request, env, ctx);
  },
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runScheduled(env, controller.cron));
  },
};
