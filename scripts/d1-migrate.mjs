#!/usr/bin/env node
// Applies Drizzle migrations (./drizzle) to the D1 database named in cloudflare.config.ts.
//   node scripts/d1-migrate.mjs --local | --remote
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const target = process.argv[2];
if (target !== "--local" && target !== "--remote") {
  console.error("usage: d1-migrate.mjs --local | --remote");
  process.exit(1);
}
const config = readFileSync(new URL("../cloudflare.config.ts", import.meta.url), "utf8");
const id = config.match(/D1_DATABASE_ID = "([^"]+)"/)?.[1];
if (!id) throw new Error("D1_DATABASE_ID not found in cloudflare.config.ts");
if (target === "--remote" && id.startsWith("00000000-")) {
  throw new Error("Set the real D1 id in cloudflare.config.ts first (npx cf d1 create iam-portal)");
}
const args = ["cf", "d1", "migrations", "apply", id, "--dir", "drizzle", ...(target === "--local" ? ["--local"] : [])];
execFileSync("npx", args, { stdio: "inherit" });
