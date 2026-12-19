/**
 * Applies the Drizzle migrations in ./drizzle to D1 from inside the Worker, so a deployment made with
 * the "Deploy to Cloudflare" button (which has no migration step) gets its tables on first use.
 *
 * It keeps the same record as `cf d1 migrations apply` (scripts/d1-migrate.mjs): the `d1_migrations`
 * table, one row per applied file name. Either tool can run first; neither re-applies the other's.
 */
import { migrationPlan } from "./plan";

// Bundled at build time: file name -> SQL.
const FILES = import.meta.glob("../../drizzle/*.sql", { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;
const MIGRATIONS = Object.entries(FILES).map(([path, sql]) => ({ name: path.split("/").pop() as string, sql }));

const TABLE = "d1_migrations";
let done: Promise<void> | null = null;

/** Runs once per isolate; a failure is retried on the next request. */
export function ensureMigrated(db: D1Database): Promise<void> {
  done ??= migrate(db).catch((e) => {
    done = null;
    throw e;
  });
  return done;
}

async function migrate(db: D1Database) {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ${TABLE} (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)`,
    )
    .run();
  const applied = (await db.prepare(`SELECT name FROM ${TABLE}`).all<{ name: string }>()).results.map((r) => r.name);
  for (const m of migrationPlan(MIGRATIONS, applied)) {
    // One batch per file: its statements and its record succeed or fail together.
    await db.batch([
      ...m.statements.map((s) => db.prepare(s)),
      db.prepare(`INSERT INTO ${TABLE} (name) VALUES (?)`).bind(m.name),
    ]);
    console.log(`applied migration ${m.name}`);
  }
}
