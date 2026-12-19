/**
 * Security headers on everything the Worker serves itself (the app shell, the API, /setup and the
 * public pages). Static files get theirs from public/_headers. The OAuth consent pages of the remote
 * MCP endpoint are left to @cloudflare/workers-oauth-provider, which sets its own.
 *
 * HTML gets a Content-Security-Policy that allows scripts only from this origin plus the inline
 * scripts in that very page (by hash, as TanStack Start writes a few into the shell), and network
 * calls only to this origin and the Auth0 domain people sign in on. The portal keeps Auth0 tokens in
 * localStorage, so this is what stands between a stray injection and those tokens.
 */

const COMMON: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
};

const INLINE_SCRIPT = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;

async function sha256(text: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return btoa(String.fromCharCode(...digest));
}

/** The CSP for one HTML page: its own inline scripts by hash, Auth0 for sign-in. */
export async function htmlPolicy(html: string, loginDomain: string) {
  const hashes = new Set<string>();
  for (const m of html.matchAll(INLINE_SCRIPT)) hashes.add(`'sha256-${await sha256(m[1])}'`);
  const auth0 = loginDomain ? ` https://${loginDomain}` : "";
  return [
    "default-src 'self'",
    `script-src 'self'${[...hashes].map((h) => ` ${h}`).join("")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: data:",
    "font-src 'self'",
    `connect-src 'self'${auth0}`,
    `frame-src${auth0 || " 'none'"}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "form-action 'self'",
  ].join("; ");
}

/** Anything that is not HTML (JSON, redirects): nothing to run, never framed. */
const OTHER_POLICY = "default-src 'none'; frame-ancestors 'none'";

/**
 * `response` with the security headers added (headers it already has are kept). `dev` leaves out
 * the CSP, which Vite's dev server (inline module scripts, a websocket) would not get through.
 */
export async function secured(
  response: Response,
  opts: { loginDomain: string; https: boolean; dev?: boolean },
): Promise<Response> {
  const isHtml = (response.headers.get("content-type") ?? "").includes("text/html");
  const html = isHtml && response.body ? await response.text() : null;
  const out = new Response(html ?? response.body, response);
  const set = (name: string, value: string) => {
    if (!out.headers.has(name)) out.headers.set(name, value);
  };
  for (const [name, value] of Object.entries(COMMON)) set(name, value);
  if (opts.https) set("strict-transport-security", "max-age=31536000");
  if (!opts.dev)
    set("content-security-policy", html !== null ? await htmlPolicy(html, opts.loginDomain) : OTHER_POLICY);
  return out;
}
