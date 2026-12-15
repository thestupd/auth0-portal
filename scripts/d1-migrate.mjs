#!/usr/bin/env node
// Applies Drizzle migrations (./drizzle) to the D1 database D1_DATABASE_ID (.env or shell).
//   node scripts/d1-migrate.mjs --local | --remote
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

const target = process.argv[2];
if (target !== "--local" && target !== "--remote") {
  console.error("usage: d1-migrate.mjs --local | --remote");
  process.exit(1);
}
if (existsSync(new URL("../.env", import.meta.url))) process.loadEnvFile(new URL("../.env", import.meta.url));
const id = process.env.D1_DATABASE_ID?.trim();
if (!id) throw new Error("D1_DATABASE_ID is not set: add it to .env (see .env.example) or the shell");
const args = ["cf", "d1", "migrations", "apply", id, "--dir", "drizzle", ...(target === "--local" ? ["--local"] : [])];
execFileSync("npx", args, { stdio: "inherit" });
