const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Pool } = require('pg');
const getDatabaseUrl = require('../database-url');

const backendEnvPath = path.resolve(__dirname, '..', '.env');
const databaseUrlKeys = [
  'DATABASE_URL',
  'POSTGRES_URL',
  'POSTGRES_PRISMA_URL',
  'POSTGRES_URL_NON_POOLING',
  'DATABASE_URI',
];

function loadDatabaseUrl() {
  const result = require('dotenv').config({ path: backendEnvPath });
  if (result.error && result.error.code !== 'ENOENT') {
    throw new Error(`Unable to read backend environment file at ${backendEnvPath}: ${result.error.message}`);
  }

  for (const key of databaseUrlKeys) {
    if (!process.env[key]?.trim() && result.parsed?.[key]?.trim()) {
      process.env[key] = result.parsed[key];
    }
  }

  const connectionString = getDatabaseUrl();
  if (!connectionString) {
    const hint = result.error?.code === 'ENOENT'
      ? ` The expected file does not exist: ${backendEnvPath}.`
      : ` No supported PostgreSQL URL was found in the process environment or ${backendEnvPath}.`;
    throw new Error(`Set a supported PostgreSQL URL before creating a backup.${hint}`);
  }

  return connectionString;
}

function quoteIdentifier(identifier) {
  return `"${identifier.replace(/"/g, '""')}"`;
}

async function createJsonBackup() {
  const connectionString = loadDatabaseUrl();

  const outputDirectory = path.resolve(
    process.env.BACKUP_DIR || path.join(os.homedir(), 'btc-db-backups')
  );
  await fs.mkdir(outputDirectory, { recursive: true, mode: 0o700 });

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outputPath = path.join(outputDirectory, `bharat-transport-${timestamp}.json`);
  const pool = new Pool({
    connectionString,
    ssl: { rejectUnauthorized: false },
    max: 1,
    connectionTimeoutMillis: 10000,
  });

  let client;
  let transactionOpen = false;
  try {
    client = await pool.connect();
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    transactionOpen = true;

    const tableResult = await client.query(`
      SELECT n.nspname AS schema_name, c.relname AS table_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p')
        AND c.relpersistence != 't'
        AND n.nspname <> 'information_schema'
        AND n.nspname !~ '^pg_'
      ORDER BY n.nspname, c.relname
    `);

    const tables = [];
    for (const { schema_name: schemaName, table_name: tableName } of tableResult.rows) {
      const qualifiedName = `${quoteIdentifier(schemaName)}.${quoteIdentifier(tableName)}`;
      const columnsResult = await client.query(
        `SELECT column_name, data_type, is_nullable
         FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2
         ORDER BY ordinal_position`,
        [schemaName, tableName]
      );
      const rowsResult = await client.query(`SELECT * FROM ONLY ${qualifiedName}`);
      tables.push({
        schema: schemaName,
        name: tableName,
        columns: columnsResult.rows,
        row_count: rowsResult.rowCount,
        rows: rowsResult.rows,
      });
    }

    await client.query('COMMIT');
    transactionOpen = false;

    const backup = {
      format: 'bharat-transport-postgresql-json-v1',
      created_at: new Date().toISOString(),
      snapshot_isolation: 'repeatable read, read only',
      table_count: tables.length,
      row_count: tables.reduce((total, table) => total + table.row_count, 0),
      tables,
    };

    await fs.writeFile(outputPath, `${JSON.stringify(backup, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });

    console.log(`Backup created and verified as JSON: ${outputPath}`);
    console.log(`Tables exported: ${backup.table_count}`);
    console.log(`Rows exported: ${backup.row_count}`);
  } catch (error) {
    if (client && transactionOpen) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error(`Backup snapshot rollback failed: ${rollbackError.message}`);
      }
    }
    throw error;
  } finally {
    client?.release();
    await pool.end();
  }
}

if (require.main === module) {
  createJsonBackup().catch((error) => {
    console.error(`JSON database backup failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { createJsonBackup };
