import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const DRY_RUN = process.argv.includes("--dry-run");
const PROJECT_REF = (
  process.env.SUPABASE_PROJECT_REF ||
  process.env.SUPABASE_PROJECT_ID ||
  ""
).trim();
const ACCESS_TOKEN = (process.env.SUPABASE_ACCESS_TOKEN || "").trim();
const MIGRATIONS_DIR = path.resolve(process.cwd(), "supabase/migrations");

if (!PROJECT_REF) {
  console.error("Missing SUPABASE_PROJECT_REF environment variable.");
  process.exit(1);
}
if (!ACCESS_TOKEN) {
  console.error("Missing SUPABASE_ACCESS_TOKEN environment variable.");
  process.exit(1);
}

const API_URL = `https://api.supabase.com/v1/projects/${encodeURIComponent(
  PROJECT_REF
)}/database/query`;

function quoteSqlLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

async function runSql(query) {
  const res = await fetch(API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query }),
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(`Supabase query failed (HTTP ${res.status}): ${rawText}`);
  }
  try {
    return JSON.parse(rawText);
  } catch {
    return [];
  }
}

function listLocalMigrations() {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));

  return files.map((file) => {
    const match = file.match(/^(\d+)_(.+)\.sql$/);
    if (!match) {
      throw new Error(
        `Invalid migration filename "${file}". Expected "<timestamp>_<name>.sql".`
      );
    }
    return {
      file,
      version: match[1],
      name: match[2],
      fullPath: path.join(MIGRATIONS_DIR, file),
    };
  });
}

async function main() {
  const localMigrations = listLocalMigrations();
  if (localMigrations.length === 0) {
    console.log("No migration files found in supabase/migrations.");
    return;
  }

  await runSql(`
    create schema if not exists supabase_migrations;
    create table if not exists supabase_migrations.schema_migrations (
      version text primary key,
      statements text[],
      name text
    );
  `);

  const appliedRows = await runSql(
    "select version from supabase_migrations.schema_migrations order by version asc;"
  );
  const appliedSet = new Set(
    Array.isArray(appliedRows)
      ? appliedRows.map((row) => String(row.version))
      : []
  );

  const pending = localMigrations.filter((m) => !appliedSet.has(m.version));
  if (pending.length === 0) {
    console.log(
      `All ${localMigrations.length} local migration(s) are already applied.`
    );
    return;
  }

  console.log(`Found ${pending.length} pending migration(s):`);
  for (const mig of pending) {
    console.log(`  - ${mig.file}`);
  }

  if (DRY_RUN) {
    console.log("Dry run complete; no SQL was executed.");
    return;
  }

  for (const mig of pending) {
    console.log(`Applying ${mig.file}...`);
    const sql = readFileSync(mig.fullPath, "utf8");
    await runSql(sql);
    await runSql(
      `insert into supabase_migrations.schema_migrations (version, name)
       values (${quoteSqlLiteral(mig.version)}, ${quoteSqlLiteral(mig.name)})
       on conflict (version) do nothing;`
    );
    console.log(`Applied ${mig.file}.`);
  }

  console.log(`Successfully applied ${pending.length} migration(s).`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
