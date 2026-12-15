/**
 * Worker entry: `/api/*` goes to Hono, everything else to TanStack Start
 * (which serves the single-page app shell). With AUTH0_MCP_CLIENT_ID set, the remote MCP
 * endpoint (/mcp) and its OAuth routes are served too (src/mcp/remote.ts).
 * Cron triggers run src/api/jobs.ts.
 */
import { createServerEntry, createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";
import api from "./api";
import { runScheduled } from "./api/jobs";
import { mcpProvider } from "./mcp/remote";

const start = createServerEntry({ fetch: createStartHandler(defaultStreamHandler) });

const app = {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    if (new URL(request.url).pathname.startsWith("/api/")) return api.fetch(request, env, ctx);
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
