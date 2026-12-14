/**
 * Worker entry: `/api/*` goes to Hono, everything else to TanStack Start
 * (which serves the single-page app shell). Cron triggers run src/api/jobs.ts.
 */
import { createServerEntry, createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";
import api from "./api";
import { runScheduled } from "./api/jobs";

const start = createServerEntry({ fetch: createStartHandler(defaultStreamHandler) });

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    if (new URL(request.url).pathname.startsWith("/api/")) return api.fetch(request, env, ctx);
    return start.fetch(request);
  },
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runScheduled(env, controller.cron));
  },
};
