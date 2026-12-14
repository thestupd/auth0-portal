import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

export function bad(message: string): never {
  throw new HTTPException(400, { message });
}

export async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json();
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {}
  return bad("Expected a JSON object body");
}

export function str(
  body: Record<string, unknown>,
  key: string,
  opts: { required?: boolean; max?: number; pattern?: RegExp } = {},
) {
  const v = body[key];
  if (v === undefined || v === null || v === "") {
    if (opts.required) bad(`${key} is required`);
    return undefined;
  }
  if (typeof v !== "string") return bad(`${key} must be a string`);
  const s = v.trim();
  if (opts.max && s.length > opts.max) bad(`${key} must be at most ${opts.max} characters`);
  if (opts.pattern && !opts.pattern.test(s)) bad(`${key} has an invalid format`);
  return s;
}

export function strList(body: Record<string, unknown>, key: string): string[] | undefined {
  const v = body[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) return bad(`${key} must be a list of strings`);
  return [...new Set((v as string[]).map((s) => s.trim()).filter(Boolean))];
}

export function urlList(body: Record<string, unknown>, key: string) {
  const list = strList(body, key);
  for (const u of list ?? []) {
    try {
      const url = new URL(u);
      if (url.protocol !== "https:" && url.hostname !== "localhost") bad(`${key}: ${u} must use https`);
    } catch {
      bad(`${key}: ${u} is not a valid URL`);
    }
  }
  return list;
}

export function bool(body: Record<string, unknown>, key: string) {
  const v = body[key];
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") return bad(`${key} must be true or false`);
  return v;
}
