import { randomUUID } from "node:crypto";

import Database from "better-sqlite3";

import {
  initializeDatabase,
  type EntryCategory,
  type EntryStatus,
  type FileSnapshot,
  type RevertLogEntry,
  type SnapshotType,
  type TimelineEntry,
} from "./schema.js";

export type { TimelineEntry, FileSnapshot, RevertLogEntry };

// ---------------------------------------------------------------------------
// Input types
// ---------------------------------------------------------------------------

export interface CreatePendingEntryData {
  agentId?: string;
  sessionKey?: string;
  toolName: string;
  toolParams?: string;
  description: string;
  category: EntryCategory;
  transcriptByteOffset?: number;
  workingDir?: string;
}

export interface FinalizeEntryData {
  status: EntryStatus;
  toolResultSummary?: string;
  durationMs?: number;
}

export interface AddFileSnapshotData {
  entryId: string;
  filePath: string;
  snapshotType: SnapshotType;
  blobHash?: string;
  fileSize?: number;
  fileMode?: number;
  fileMtime?: number;
  existsOnDisk: boolean;
  skippedReason?: string;
}

export interface ListEntriesOptions {
  sessionKey?: string;
  agentId?: string;
  category?: EntryCategory;
  status?: EntryStatus;
  limit?: number;
  offset?: number;
  before?: number;
  after?: number;
}

export interface AddRevertLogData {
  targetEntryId: string;
  entriesReverted: number;
  filesRestored: number;
  conflicts?: string;
}

export interface TimelineStats {
  totalEntries: number;
  totalSnapshots: number;
  oldestEntry?: number;
  newestEntry?: number;
}

// ---------------------------------------------------------------------------
// TimelineDb
// ---------------------------------------------------------------------------

export class TimelineDb {
  private db: Database.Database;

  // Prepared statements (lazily assigned in constructor).
  private stmtInsertEntry: Database.Statement;
  private stmtFinalizeEntry: Database.Statement;
  private stmtInsertSnapshot: Database.Statement;
  private stmtGetEntry: Database.Statement;
  private stmtGetEntrySnapshots: Database.Statement;
  private stmtMarkReverted: Database.Statement;
  private stmtInsertRevertLog: Database.Statement;
  private stmtTotalEntries: Database.Statement;
  private stmtTotalSnapshots: Database.Statement;
  private stmtOldestEntry: Database.Statement;
  private stmtNewestEntry: Database.Statement;
  private stmtFileHistory: Database.Statement;
  private stmtGetEntriesAfter: Database.Statement;
  private stmtDeleteEntriesBefore: Database.Statement;
  private stmtDeleteSnapshotsBefore: Database.Statement;
  private stmtBlobHashesBefore: Database.Statement;

  constructor(dbPath: string) {
    this.db = initializeDatabase(dbPath);

    // -----------------------------------------------------------------------
    // Prepared statements
    // -----------------------------------------------------------------------

    this.stmtInsertEntry = this.db.prepare(`
      INSERT INTO timeline_entries
        (id, created_at, agent_id, session_key, tool_name, tool_params,
         description, category, status, transcript_byte_offset, working_dir)
      VALUES
        (@id, @createdAt, @agentId, @sessionKey, @toolName, @toolParams,
         @description, @category, 'pending', @transcriptByteOffset, @workingDir)
    `);

    this.stmtFinalizeEntry = this.db.prepare(`
      UPDATE timeline_entries
      SET status              = @status,
          tool_result_summary = @toolResultSummary,
          duration_ms         = @durationMs
      WHERE id = @id
    `);

    this.stmtInsertSnapshot = this.db.prepare(`
      INSERT INTO file_snapshots
        (id, entry_id, file_path, snapshot_type, blob_hash, file_size,
         file_mode, file_mtime, exists_on_disk, skipped_reason)
      VALUES
        (@id, @entryId, @filePath, @snapshotType, @blobHash, @fileSize,
         @fileMode, @fileMtime, @existsOnDisk, @skippedReason)
    `);

    this.stmtGetEntry = this.db.prepare(
      `SELECT * FROM timeline_entries WHERE id = ?`,
    );

    this.stmtGetEntrySnapshots = this.db.prepare(
      `SELECT * FROM file_snapshots WHERE entry_id = ? ORDER BY snapshot_type`,
    );

    this.stmtMarkReverted = this.db.prepare(`
      UPDATE timeline_entries
      SET status = 'reverted', reverted_at = @revertedAt
      WHERE id = @id
    `);

    this.stmtInsertRevertLog = this.db.prepare(`
      INSERT INTO revert_log
        (id, created_at, target_entry_id, entries_reverted, files_restored, conflicts)
      VALUES
        (@id, @createdAt, @targetEntryId, @entriesReverted, @filesRestored, @conflicts)
    `);

    this.stmtTotalEntries = this.db.prepare(
      `SELECT COUNT(*) AS count FROM timeline_entries`,
    );

    this.stmtTotalSnapshots = this.db.prepare(
      `SELECT COUNT(*) AS count FROM file_snapshots`,
    );

    this.stmtOldestEntry = this.db.prepare(
      `SELECT MIN(created_at) AS ts FROM timeline_entries`,
    );

    this.stmtNewestEntry = this.db.prepare(
      `SELECT MAX(created_at) AS ts FROM timeline_entries`,
    );

    this.stmtFileHistory = this.db.prepare(`
      SELECT te.* FROM timeline_entries te
      JOIN file_snapshots fs ON fs.entry_id = te.id
      WHERE fs.file_path = ?
      GROUP BY te.id
      ORDER BY te.created_at DESC
      LIMIT ?
    `);

    this.stmtGetEntriesAfter = this.db.prepare(`
      SELECT * FROM timeline_entries
      WHERE created_at > (SELECT created_at FROM timeline_entries WHERE id = ?)
      ORDER BY created_at ASC
    `);

    this.stmtDeleteEntriesBefore = this.db.prepare(`
      DELETE FROM timeline_entries WHERE created_at < ?
    `);

    this.stmtDeleteSnapshotsBefore = this.db.prepare(`
      DELETE FROM file_snapshots
      WHERE entry_id IN (SELECT id FROM timeline_entries WHERE created_at < ?)
    `);

    this.stmtBlobHashesBefore = this.db.prepare(`
      SELECT DISTINCT blob_hash FROM file_snapshots
      WHERE blob_hash IS NOT NULL
        AND entry_id IN (SELECT id FROM timeline_entries WHERE created_at < ?)
    `);
  }

  // -----------------------------------------------------------------------
  // Public API
  // -----------------------------------------------------------------------

  /**
   * Insert a new timeline entry with status `pending`. Returns the generated
   * entry id.
   */
  createPendingEntry(data: CreatePendingEntryData): string {
    const id = randomUUID();
    const now = Date.now();

    this.stmtInsertEntry.run({
      id,
      createdAt: now,
      agentId: data.agentId ?? null,
      sessionKey: data.sessionKey ?? null,
      toolName: data.toolName,
      toolParams: data.toolParams ?? null,
      description: data.description,
      category: data.category,
      transcriptByteOffset: data.transcriptByteOffset ?? null,
      workingDir: data.workingDir ?? null,
    });

    return id;
  }

  /** Transition an entry out of the `pending` state. */
  finalizeEntry(id: string, data: FinalizeEntryData): void {
    this.stmtFinalizeEntry.run({
      id,
      status: data.status,
      toolResultSummary: data.toolResultSummary ?? null,
      durationMs: data.durationMs ?? null,
    });
  }

  /** Record a file snapshot (before or after) for an entry. Returns the snapshot id. */
  addFileSnapshot(data: AddFileSnapshotData): string {
    const id = randomUUID();

    this.stmtInsertSnapshot.run({
      id,
      entryId: data.entryId,
      filePath: data.filePath,
      snapshotType: data.snapshotType,
      blobHash: data.blobHash ?? null,
      fileSize: data.fileSize ?? null,
      fileMode: data.fileMode ?? null,
      fileMtime: data.fileMtime ?? null,
      existsOnDisk: data.existsOnDisk ? 1 : 0,
      skippedReason: data.skippedReason ?? null,
    });

    return id;
  }

  /** Retrieve a single timeline entry by id (or null). */
  getEntry(id: string): TimelineEntry | null {
    return (this.stmtGetEntry.get(id) as TimelineEntry | undefined) ?? null;
  }

  /** Get all file snapshots associated with a timeline entry. */
  getEntrySnapshots(entryId: string): FileSnapshot[] {
    return this.stmtGetEntrySnapshots.all(entryId) as FileSnapshot[];
  }

  /**
   * Query timeline entries with optional filters, pagination, and date range.
   * Returns the matching entries and the total count (for pagination).
   */
  listEntries(opts: ListEntriesOptions): {
    entries: TimelineEntry[];
    total: number;
  } {
    const conditions: string[] = [];
    const bindings: Record<string, unknown> = {};

    if (opts.sessionKey !== undefined) {
      conditions.push("session_key = @sessionKey");
      bindings.sessionKey = opts.sessionKey;
    }
    if (opts.agentId !== undefined) {
      conditions.push("agent_id = @agentId");
      bindings.agentId = opts.agentId;
    }
    if (opts.category !== undefined) {
      conditions.push("category = @category");
      bindings.category = opts.category;
    }
    if (opts.status !== undefined) {
      conditions.push("status = @status");
      bindings.status = opts.status;
    }
    if (opts.before !== undefined) {
      conditions.push("created_at < @before");
      bindings.before = opts.before;
    }
    if (opts.after !== undefined) {
      conditions.push("created_at > @after");
      bindings.after = opts.after;
    }

    const where =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS count FROM timeline_entries ${where}`)
      .get(bindings) as { count: number };

    const limit = opts.limit ?? 50;
    const offset = opts.offset ?? 0;

    const entries = this.db
      .prepare(
        `SELECT * FROM timeline_entries ${where}
         ORDER BY created_at DESC
         LIMIT @_limit OFFSET @_offset`,
      )
      .all({ ...bindings, _limit: limit, _offset: offset }) as TimelineEntry[];

    return { entries, total: countRow.count };
  }

  /**
   * Get all timeline entries created after the given entry (by creation
   * time). Useful for building revert plans.
   */
  getEntriesAfter(entryId: string): TimelineEntry[] {
    return this.stmtGetEntriesAfter.all(entryId) as TimelineEntry[];
  }

  /** Mark an entry as reverted with the current timestamp. */
  markReverted(id: string): void {
    this.stmtMarkReverted.run({ id, revertedAt: Date.now() });
  }

  /** Record a revert operation. Returns the revert log id. */
  addRevertLog(data: AddRevertLogData): string {
    const id = randomUUID();
    const now = Date.now();

    this.stmtInsertRevertLog.run({
      id,
      createdAt: now,
      targetEntryId: data.targetEntryId,
      entriesReverted: data.entriesReverted,
      filesRestored: data.filesRestored,
      conflicts: data.conflicts ?? null,
    });

    return id;
  }

  /** Aggregate stats about the database. */
  getStats(): TimelineStats {
    const totalEntries = (
      this.stmtTotalEntries.get() as { count: number }
    ).count;
    const totalSnapshots = (
      this.stmtTotalSnapshots.get() as { count: number }
    ).count;
    const oldest = (this.stmtOldestEntry.get() as { ts: number | null }).ts;
    const newest = (this.stmtNewestEntry.get() as { ts: number | null }).ts;

    return {
      totalEntries,
      totalSnapshots,
      ...(oldest !== null ? { oldestEntry: oldest } : {}),
      ...(newest !== null ? { newestEntry: newest } : {}),
    };
  }

  /**
   * Return the timeline entries that touched the given file path, ordered by
   * newest first.
   */
  getFileHistory(filePath: string, limit = 50): TimelineEntry[] {
    return this.stmtFileHistory.all(filePath, limit) as TimelineEntry[];
  }

  /**
   * Delete all entries (and their snapshots) created before the given
   * timestamp. Returns the blob hashes that were referenced by the deleted
   * snapshots so the caller can clean up the blob store.
   */
  deleteEntriesBefore(timestamp: number): string[] {
    const hashes = (
      this.stmtBlobHashesBefore.all(timestamp) as { blob_hash: string }[]
    ).map((row) => row.blob_hash);

    // Snapshots are cascade-deleted via FK, but we delete explicitly first
    // because cascade requires the FK pragma to be on (which we set in
    // initializeDatabase). Belt-and-suspenders approach.
    this.stmtDeleteSnapshotsBefore.run(timestamp);
    this.stmtDeleteEntriesBefore.run(timestamp);

    return hashes;
  }

  /** Close the underlying database connection. */
  close(): void {
    this.db.close();
  }
}
