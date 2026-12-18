#!/usr/bin/env node
// Refuses to deploy with settings missing. Without PORTAL_HOST a deploy would detach the
// custom domain; without the others the build fails later with a less helpful error.
import { existsSync } from "node:fs";

if (existsSync(".env")) process.loadEnvFile(".env");
const required = [
  "AUTH0_DOMAIN",
  "AUTH0_SPA_CLIENT_ID",
  "CLAIM_NAMESPACE",
  "D1_DATABASE_ID",
  "OAUTH_KV_ID",
  "PORTAL_HOST",
];
const missing = required.filter((name) => !process.env[name]?.trim());
if (missing.length) {
  console.error(`Not set: ${missing.join(", ")}. Add them to .env (see .env.example) or the shell.`);
  process.exit(1);
}
console.log(`Deploying to ${process.env.PORTAL_HOST.trim()}`);
