import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it } from "vitest";
import { registerTools } from "./tools";

type Handler = (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>;

/** The tools registered against a portal that answers from a table and records what it was asked. */
function setup(answers: Record<string, unknown> = {}) {
  const tools = new Map<string, { handler: Handler; annotations: { readOnlyHint?: boolean } }>();
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const server = {
    registerTool: (name: string, config: { annotations: object }, handler: Handler) => {
      if (tools.has(name)) throw new Error(`Tool ${name} registered twice`);
      tools.set(name, { handler, annotations: config.annotations });
    },
  } as unknown as McpServer;
  registerTools(server, async <T>(method: string, path: string, body?: unknown) => {
    calls.push({ method, path, ...(body === undefined ? {} : { body }) });
    return (answers[`${method} ${path}`] ?? null) as T;
  });
  const run = async (name: string, args: object = {}) => {
    const r = await (tools.get(name) as { handler: Handler }).handler(args);
    return { text: r.content[0].text, isError: r.isError ?? false };
  };
  return { tools, calls, run };
}

const clients = [
  { clientId: "c_web", name: "Shop", type: "web", permissions: [] },
  { clientId: "c_ci", name: "shop-worker", type: "machine", permissions: ["orders:read"] },
];
const roles = [{ id: "rol_1", name: "Billing Reader" }];

describe("MCP tools", () => {
  it("cover clients and access requests by name, next to the general api_request", () => {
    const { tools } = setup();
    for (const name of [
      "list_clients",
      "add_client",
      "set_client_permissions",
      "delete_client",
      "application_access",
      "remove_application_access",
      "list_requestable_roles",
      "list_requests",
      "request_access",
      "decide_request",
      "cancel_request",
      "api_request",
    ])
      expect(tools.has(name), name).toBe(true);
    // Only looking is marked as safe to do without asking.
    for (const name of ["list_clients", "application_access", "list_requestable_roles", "list_requests"])
      expect(tools.get(name)?.annotations.readOnlyHint, name).toBe(true);
    for (const name of ["add_client", "request_access", "decide_request", "delete_client"])
      expect(tools.get(name)?.annotations.readOnlyHint, name).toBe(false);
  });

  it("ask for a role for a client named by name, as itself", async () => {
    const { calls, run } = setup({ "GET /roles": roles, "GET /applications/shop/clients": clients });
    const r = await run("request_access", {
      role: "billing reader",
      reason: "Nightly export",
      for: "client",
      application: "shop",
      client: "Shop-Worker",
    });
    expect(r.isError).toBe(false);
    expect(calls.at(-1)).toEqual({
      method: "POST",
      path: "/requests",
      body: { roleId: "rol_1", reason: "Nightly export", kind: "application", app: "shop", clientId: "c_ci" },
    });
  });

  it("ask for a client's signed-in users, for a group and for yourself with the right kind", async () => {
    const { calls, run } = setup({
      "GET /roles": roles,
      "GET /applications/shop/clients": clients,
      "GET /groups": [{ id: "g1", name: "platform" }],
    });
    await run("request_access", {
      role: "rol_1",
      reason: "r",
      for: "client_users",
      application: "shop",
      client: "c_web",
    });
    expect(calls.at(-1)?.body).toMatchObject({ kind: "delegated", app: "shop", clientId: "c_web" });
    await run("request_access", { role: "rol_1", reason: "r", for: "group", group: "platform" });
    expect(calls.at(-1)?.body).toMatchObject({ kind: "group", groupId: "g1" });
    await run("request_access", { role: "rol_1", reason: "r", for: "me", expiresAt: "2027-01-31" });
    expect(calls.at(-1)?.body).toMatchObject({ kind: "user", expiresAt: "2027-01-31" });
  });

  it("say what is missing or unknown instead of sending a request", async () => {
    const { calls, run } = setup({ "GET /roles": roles, "GET /applications/shop/clients": clients });
    const noClient = await run("request_access", { role: "rol_1", reason: "r", for: "client", application: "shop" });
    expect(noClient).toMatchObject({ isError: true });
    const unknown = await run("request_access", {
      role: "rol_1",
      reason: "r",
      for: "client",
      application: "shop",
      client: "nope",
    });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toMatch(/Clients: Shop, shop-worker/);
    const noRole = await run("request_access", { role: "Nope", reason: "r" });
    expect(noRole.text).toMatch(/No role Nope/);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("decide and cancel requests", async () => {
    const { calls, run } = setup();
    await run("decide_request", { id: "r 1", approve: true, note: "ok" });
    expect(calls.at(-1)).toEqual({ method: "POST", path: "/requests/r%201/approve", body: { note: "ok" } });
    await run("decide_request", { id: "r1", approve: false });
    expect(calls.at(-1)).toEqual({ method: "POST", path: "/requests/r1/deny", body: {} });
    await run("cancel_request", { id: "r1" });
    expect(calls.at(-1)).toEqual({ method: "DELETE", path: "/requests/r1" });
  });

  it("set and remove a client's permissions and delete it, by name", async () => {
    const { calls, run } = setup({ "GET /applications/shop/clients": clients });
    await run("set_client_permissions", { application: "shop", client: "shop-worker", permissions: ["orders:read"] });
    expect(calls.at(-1)).toEqual({
      method: "PUT",
      path: "/applications/shop/clients/c_ci/permissions",
      body: { permissions: ["orders:read"] },
    });
    await run("delete_client", { application: "shop", client: "c_web" });
    expect(calls.at(-1)).toEqual({ method: "DELETE", path: "/applications/shop/clients/c_web" });
  });

  it("show access both ways and remove one kind of it", async () => {
    const callers = [
      { clientId: "c_ci", name: "shop-worker", app: "shop", kind: "application" },
      { clientId: "c_web", name: "Shop", app: "shop", kind: "delegated" },
    ];
    const { calls, run } = setup({
      "GET /applications/billing/api-access": { enforced: true, access: [] },
      "GET /applications/billing/external-access": callers,
    });
    const shown = JSON.parse((await run("application_access", { application: "billing" })).text);
    expect(shown).toEqual({ mayCall: [], calledBy: callers, actingForSignedInUsersNeedsApproval: true });

    await run("remove_application_access", { application: "billing", client: "Shop", forSignedInUsers: true });
    expect(calls.at(-1)).toEqual({
      method: "DELETE",
      path: "/applications/billing/external-access/c_web?kind=delegated",
    });
    await run("remove_application_access", { application: "billing", client: "shop-worker", forSignedInUsers: false });
    expect(calls.at(-1)).toEqual({ method: "DELETE", path: "/applications/billing/external-access/c_ci" });
    // The web client has no access as itself: nothing is removed.
    const before = calls.length;
    const none = await run("remove_application_access", { application: "billing", client: "Shop" });
    expect(none.isError).toBe(true);
    expect(calls.slice(before).some((c) => c.method === "DELETE")).toBe(false);
  });
});
