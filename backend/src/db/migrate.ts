import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { loadConfig } from '../config.js';

export async function runMigrations(databaseUrl?: string): Promise<void> {
  const cfg = loadConfig();
  const url = databaseUrl ?? cfg.databaseUrl;
  if (!url) {
    throw new Error('DATABASE_URL is not set; cannot run PostgreSQL migrations.');
  }

  const __dirname = dirname(fileURLToPath(import.meta.url));
  const schemaPath = join(__dirname, 'schema.sql');
  const sql = await readFile(schemaPath, 'utf8');

  const pool = new Pool({ connectionString: url });
  try {
    await pool.query(sql);
    console.log('PostgreSQL schema migration applied successfully.');
  } finally {
    await pool.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runMigrations().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
