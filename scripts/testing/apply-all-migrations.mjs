import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { pg_stat_statements } from '@electric-sql/pglite/contrib/pg_stat_statements';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export async function replayLocalMigrations() {
  const root = new URL('../../supabase/migrations/', import.meta.url);
  const files = (await readdir(root)).filter(name => name.endsWith('.sql')).sort();
  const db = new PGlite({ extensions: { btree_gist, pg_stat_statements, pg_trgm, pgcrypto, uuid_ossp } });
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
      CREATE SCHEMA storage;
      CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      CREATE TABLE storage.objects (id uuid PRIMARY KEY, bucket_id text, name text);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      CREATE SCHEMA cron;
      CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS $$ SELECT 1::bigint $$;
    `);
    for (const name of files) {
      const sql = await readFile(new URL(name, root), 'utf8');
      // shortcut: Supabase-only extensions are skipped in PGlite, use Supabase Postgres to verify them.
      await db.exec(sql.replace(/^CREATE EXTENSION IF NOT EXISTS "(?:pg_cron|pg_net|supabase_vault|vector)"[^;]*;$/gm, ''));
      console.log(`ok  ${name}`);
    }
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = await replayLocalMigrations();
  await db.close();
}
