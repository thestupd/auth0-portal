import { defineConfig } from "drizzle-kit";

// Generates SQL migrations from src/db/schema.ts into ./drizzle (`npm run db:generate`).
// They are applied with `cf d1 migrations apply` (see package.json).
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
});
