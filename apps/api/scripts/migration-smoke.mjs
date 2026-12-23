import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { PrismaClient } from "@prisma/client";

const EXPECTED_DB = "gateway_migration_test";

function parseFixtureUrl(rawUrl) {
  if (!rawUrl || !rawUrl.trim()) {
    throw new Error("MIGRATION_TEST_DATABASE_URL is required (never falls back to DATABASE_URL).");
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("MIGRATION_TEST_DATABASE_URL must be a valid PostgreSQL URL.");
  }
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("MIGRATION_TEST_DATABASE_URL must use the postgresql:// scheme.");
  }
  if (parsed.hostname !== "127.0.0.1") {
    throw new Error("MIGRATION_TEST_DATABASE_URL must target loopback host 127.0.0.1.");
  }
  if (parsed.pathname !== `/${EXPECTED_DB}`) {
    throw new Error(`MIGRATION_TEST_DATABASE_URL must target database /${EXPECTED_DB}.`);
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new Error("MIGRATION_TEST_DATABASE_URL must not include query parameters or fragments.");
  }
  return parsed;
}

function urlForSchema(baseUrl, schema) {
  const next = new URL(baseUrl.toString());
  next.searchParams.set("schema", schema);
  return next.toString();
}

function runPrisma(args, databaseUrl) {
  const apiDir = resolve(import.meta.dirname, "..");
  const prismaBin = resolve(apiDir, "node_modules/.bin/prisma");
  return execFileSync(prismaBin, args, {
    cwd: apiDir,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function main() {
  const baseUrl = parseFixtureUrl(process.env.MIGRATION_TEST_DATABASE_URL);
  const runId = randomBytes(6).toString("hex");
  const freshSchema = `mig_smoke_fresh_${runId}`;
  const legacySchema = `mig_smoke_legacy_${runId}`;
  const createdSchemas = [];

  const adminClient = new PrismaClient({
    datasources: { db: { url: baseUrl.toString() } },
  });
  const schemaClients = [];
  let primaryError = null;

  try {
    await adminClient.$connect();

    // 1. Fresh empty schema: deploy migrations twice and verify resulting tables/columns.
    await adminClient.$executeRawUnsafe(`CREATE SCHEMA "${freshSchema}"`);
    createdSchemas.push(freshSchema);
    const freshUrl = urlForSchema(baseUrl, freshSchema);

    runPrisma(["migrate", "deploy"], freshUrl);
    const repeatFresh = runPrisma(["migrate", "deploy"], freshUrl);
    assert.match(repeatFresh, /No pending migrations to apply/i);

    const freshClient = new PrismaClient({ datasources: { db: { url: freshUrl } } });
    schemaClients.push(freshClient);
    const freshUsers = await freshClient.$queryRawUnsafe(
      `SELECT to_regclass('"${freshSchema}".users')::text AS reg`,
    );
    assert.equal(freshUsers[0]?.reg ?? null, null);

    const freshColumns = await freshClient.$queryRawUnsafe(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1`,
      freshSchema,
    );
    const freshColSet = new Set(freshColumns.map((r) => `${r.table_name}.${r.column_name}`));
    assert.equal(freshColSet.has("api_keys.user_id"), false);
    assert.equal(freshColSet.has("audit_logs.user_id"), false);
    assert.equal(freshColSet.has("api_keys.rate_limit_per_minute"), true);
    assert.equal(freshColSet.has("api_keys.monthly_quota"), true);
    assert.equal(freshColSet.has("audit_logs.target_url"), true);
    assert.equal(freshColSet.has("audit_logs.api_key_id"), true);
    assert.equal(freshColSet.has("rate_limits.key"), true);

    // 2. Seeded legacy schema: adopt baseline, simulate missing target_url + owner-linked data,
    //    then run migrate deploy twice and verify destructive cutover + retention + repair.
    await adminClient.$executeRawUnsafe(`CREATE SCHEMA "${legacySchema}"`);
    createdSchemas.push(legacySchema);
    const legacyUrl = urlForSchema(baseUrl, legacySchema);

    runPrisma(
      [
        "db",
        "execute",
        "--schema",
        "prisma/schema.prisma",
        "--file",
        "prisma/migrations/00000000000000_baseline/migration.sql",
      ],
      legacyUrl,
    );
    runPrisma(["migrate", "resolve", "--applied", "00000000000000_baseline"], legacyUrl);

    const legacyClient = new PrismaClient({ datasources: { db: { url: legacyUrl } } });
    schemaClients.push(legacyClient);
    await legacyClient.$executeRawUnsafe(
      `ALTER TABLE "${legacySchema}".audit_logs DROP COLUMN IF EXISTS target_url`,
    );
    await legacyClient.$executeRawUnsafe(
      `INSERT INTO "${legacySchema}".users (id, email, name, password_hash, is_admin) VALUES ('u1', 'legacy@example.com', 'Legacy', 'hash', true)`,
    );
    await legacyClient.$executeRawUnsafe(
      `INSERT INTO "${legacySchema}".api_keys (id, user_id, name, key_hash, key_prefix) VALUES ('k1', 'u1', 'legacy-key', 'kh', 'fc_legacy')`,
    );
    await legacyClient.$executeRawUnsafe(
      `INSERT INTO "${legacySchema}".audit_logs (id, created_at, method, path, route_mode, backend_used, status_code, duration_ms, user_id) VALUES ('a1', NOW(), 'POST', '/v1/scrape', 'cloud-first', 'cloud', 200, 10, 'u1')`,
    );
    await legacyClient.$executeRawUnsafe(
      `INSERT INTO "${legacySchema}".settings (key, value) VALUES ('user_inactivity_suspend_days', '30'), ('default_route_mode', 'hybrid')`,
    );

    runPrisma(["migrate", "deploy"], legacyUrl);
    const repeatLegacy = runPrisma(["migrate", "deploy"], legacyUrl);
    assert.match(repeatLegacy, /No pending migrations to apply/i);

    const legacyUsers = await legacyClient.$queryRawUnsafe(
      `SELECT to_regclass('"${legacySchema}".users')::text AS reg`,
    );
    assert.equal(legacyUsers[0]?.reg ?? null, null);

    const legacyColumns = await legacyClient.$queryRawUnsafe(
      `SELECT table_name, column_name, is_nullable FROM information_schema.columns WHERE table_schema = $1`,
      legacySchema,
    );
    const legacyColMap = new Map(legacyColumns.map((r) => [`${r.table_name}.${r.column_name}`, r]));
    assert.equal(legacyColMap.has("api_keys.user_id"), false);
    assert.equal(legacyColMap.has("audit_logs.user_id"), false);
    assert.equal(legacyColMap.get("audit_logs.target_url")?.is_nullable, "NO");

    const keyCount = await legacyClient.$queryRawUnsafe(
      `SELECT COUNT(*)::int AS c FROM "${legacySchema}".api_keys`,
    );
    const auditCount = await legacyClient.$queryRawUnsafe(
      `SELECT COUNT(*)::int AS c FROM "${legacySchema}".audit_logs`,
    );
    assert.equal(keyCount[0]?.c, 0);
    assert.equal(auditCount[0]?.c, 0);

    const settingsRows = await legacyClient.$queryRawUnsafe(
      `SELECT key, value FROM "${legacySchema}".settings ORDER BY key`,
    );
    assert.deepEqual(settingsRows, [{ key: "default_route_mode", value: "hybrid" }]);

    // Verify target_url defaults cleanly when omitted on insert.
    await legacyClient.$executeRawUnsafe(
      `INSERT INTO "${legacySchema}".audit_logs (id, created_at, method, path, route_mode, backend_used, status_code, duration_ms) VALUES ('a2', NOW(), 'GET', '/v1/test', 'hybrid', 'self-hosted', 200, 5)`,
    );
    const insertedAudit = await legacyClient.$queryRawUnsafe(
      `SELECT target_url FROM "${legacySchema}".audit_logs WHERE id = 'a2'`,
    );
    assert.equal(insertedAudit[0]?.target_url, "");
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    await Promise.allSettled(schemaClients.map((c) => c.$disconnect()));
    const cleanupErrors = [];
    for (const schema of createdSchemas) {
      try {
        await adminClient.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } catch (error) {
        cleanupErrors.push(
          `DROP SCHEMA ${schema}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    await adminClient.$disconnect().catch((error) => {
      cleanupErrors.push(
        `admin disconnect: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    if (cleanupErrors.length > 0) {
      if (primaryError) {
        console.error(`Cleanup failed after test error: ${cleanupErrors.join("; ")}`);
      } else {
        // Only reached when the try block succeeded, so no earlier error is replaced.
        // eslint-disable-next-line no-unsafe-finally
        throw new Error(`Fixture cleanup failed: ${cleanupErrors.join("; ")}`);
      }
    }
  }
  console.log("Migration smoke test passed (fresh and legacy schemas verified).");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
