import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS } from "./migrations.js";

export interface DatabaseOptions {
  path: string;
}

export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  runMigrations(db);
  return db;
}

export function runMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);

  const applied = new Set(
    (db.prepare("SELECT version FROM schema_migrations").all() as Array<{ version: number }>).map(
      (row) => row.version,
    ),
  );

  // Table rebuilds (e.g. making tasks.project_id nullable) must run without FK enforcement.
  db.exec("PRAGMA foreign_keys = OFF;");
  try {
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      db.exec("BEGIN IMMEDIATE;");
      try {
        db.exec(migration.sql);
        db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
          migration.version,
          migration.name,
          Date.now(),
        );
        db.exec("COMMIT;");
      } catch (error) {
        db.exec("ROLLBACK;");
        throw error;
      }
    }
  } finally {
    db.exec("PRAGMA foreign_keys = ON;");
  }
}
