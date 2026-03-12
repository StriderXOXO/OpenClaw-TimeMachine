import Database from "better-sqlite3";

// ---------------------------------------------------------------------------
// SQL constants
// ---------------------------------------------------------------------------

export const SQL_CREATE_TIMELINE_ENTRIES = `
CREATE TABLE IF NOT EXISTS timeline_entries (
  id                    TEXT    PRIMARY KEY,
  created_at            INTEGER,
  agent_id              TEXT,
  session_key           TEXT,
  tool_name             TEXT    NOT NULL,
  tool_params           TEXT,
  tool_result_summary   TEXT,
  duration_ms           INTEGER,
  description           TEXT    NOT NULL,
  category              TEXT    NOT NULL
                          CHECK (category IN ('file_edit','file_create','file_delete','command','message','browser','other')),
  status                TEXT    NOT NULL DEFAULT 'completed'
                          CHECK (status IN ('completed','reverted','failed','pending')),
  reverted_at           INTEGER,
  transcript_byte_offset INTEGER,
  working_dir           TEXT
);`;

export const SQL_CREATE_FILE_SNAPSHOTS = `
CREATE TABLE IF NOT EXISTS file_snapshots (
  id              TEXT    PRIMARY KEY,
  entry_id        TEXT    NOT NULL REFERENCES timeline_entries(id) ON DELETE CASCADE,
  file_path       TEXT    NOT NULL,
  snapshot_type   TEXT    NOT NULL CHECK (snapshot_type IN ('before','after')),
  blob_hash       TEXT,
  file_size       INTEGER,
  file_mode       INTEGER,
  file_mtime      INTEGER,
  exists_on_disk  INTEGER NOT NULL,
  skipped_reason  TEXT
);`;

export const SQL_CREATE_REVERT_LOG = `
CREATE TABLE IF NOT EXISTS revert_log (
  id                TEXT    PRIMARY KEY,
  created_at        INTEGER,
  target_entry_id   TEXT    NOT NULL,
  entries_reverted   INTEGER,
  files_restored     INTEGER,
  conflicts          TEXT
);`;

export const SQL_CREATE_INDEX_ENTRIES_CREATED_AT =
  `CREATE INDEX IF NOT EXISTS idx_timeline_entries_created_at ON timeline_entries(created_at);`;

export const SQL_CREATE_INDEX_ENTRIES_SESSION_KEY =
  `CREATE INDEX IF NOT EXISTS idx_timeline_entries_session_key ON timeline_entries(session_key);`;

export const SQL_CREATE_INDEX_ENTRIES_STATUS =
  `CREATE INDEX IF NOT EXISTS idx_timeline_entries_status ON timeline_entries(status);`;

export const SQL_CREATE_INDEX_SNAPSHOTS_ENTRY_ID =
  `CREATE INDEX IF NOT EXISTS idx_file_snapshots_entry_id ON file_snapshots(entry_id);`;

export const SQL_CREATE_INDEX_SNAPSHOTS_FILE_PATH =
  `CREATE INDEX IF NOT EXISTS idx_file_snapshots_file_path ON file_snapshots(file_path);`;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type EntryCategory =
  | "file_edit"
  | "file_create"
  | "file_delete"
  | "command"
  | "message"
  | "browser"
  | "other";

export type EntryStatus = "completed" | "reverted" | "failed" | "pending";

export type SnapshotType = "before" | "after";

export interface TimelineEntry {
  id: string;
  created_at: number | null;
  agent_id: string | null;
  session_key: string | null;
  tool_name: string;
  tool_params: string | null;
  tool_result_summary: string | null;
  duration_ms: number | null;
  description: string;
  category: EntryCategory;
  status: EntryStatus;
  reverted_at: number | null;
  transcript_byte_offset: number | null;
  working_dir: string | null;
}

export interface FileSnapshot {
  id: string;
  entry_id: string;
  file_path: string;
  snapshot_type: SnapshotType;
  blob_hash: string | null;
  file_size: number | null;
  file_mode: number | null;
  file_mtime: number | null;
  exists_on_disk: number;
  skipped_reason: string | null;
}

export interface RevertLogEntry {
  id: string;
  created_at: number | null;
  target_entry_id: string;
  entries_reverted: number | null;
  files_restored: number | null;
  conflicts: string | null; // JSON string
}

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------

export function initializeDatabase(dbPath: string): Database.Database {
  const db = new Database(dbPath);

  // Enable WAL mode for better concurrent read performance.
  db.pragma("journal_mode = WAL");

  // Enable foreign key enforcement (off by default in SQLite).
  db.pragma("foreign_keys = ON");

  db.exec(SQL_CREATE_TIMELINE_ENTRIES);
  db.exec(SQL_CREATE_FILE_SNAPSHOTS);
  db.exec(SQL_CREATE_REVERT_LOG);

  db.exec(SQL_CREATE_INDEX_ENTRIES_CREATED_AT);
  db.exec(SQL_CREATE_INDEX_ENTRIES_SESSION_KEY);
  db.exec(SQL_CREATE_INDEX_ENTRIES_STATUS);
  db.exec(SQL_CREATE_INDEX_SNAPSHOTS_ENTRY_ID);
  db.exec(SQL_CREATE_INDEX_SNAPSHOTS_FILE_PATH);

  return db;
}
