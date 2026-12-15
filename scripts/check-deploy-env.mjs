#!/usr/bin/env node
// Refuses to deploy without PORTAL_HOST: deploying without it would detach the custom domain.
import { existsSync } from "node:fs";

if (existsSync(".env")) process.loadEnvFile(".env");
if (!process.env.PORTAL_HOST?.trim()) {
  console.error("PORTAL_HOST is not set. Put PORTAL_HOST=iam.example.com in .env (see .env.example) or the shell.");
  process.exit(1);
}
console.log(`Deploying to ${process.env.PORTAL_HOST.trim()}`);
