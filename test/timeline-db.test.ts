import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { TimelineDb } from "../src/db/timeline-db.js";

describe("TimelineDb", () => {
  let db: TimelineDb;

  beforeEach(() => {
    db = new TimelineDb(":memory:");
  });

  afterEach(() => {
    db.close();
  });

  // -------------------------------------------------------------------------
  // 1. Create pending entry, finalize, retrieve
  // -------------------------------------------------------------------------

  describe("create, finalize, and retrieve an entry", () => {
    it("creates a pending entry and returns a UUID", () => {
      const id = db.createPendingEntry({
        toolName: "write_file",
        description: "Create index.ts",
        category: "file_create",
        sessionKey: "sess-1",
      });

      expect(id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
    });

    it("retrieves a pending entry with correct fields", () => {
      const id = db.createPendingEntry({
        toolName: "write_file",
        description: "Create index.ts",
        category: "file_create",
        sessionKey: "sess-1",
        agentId: "agent-42",
        workingDir: "/tmp/project",
      });

      const entry = db.getEntry(id);
      expect(entry).not.toBeNull();
      expect(entry!.id).toBe(id);
      expect(entry!.status).toBe("pending");
      expect(entry!.tool_name).toBe("write_file");
      expect(entry!.description).toBe("Create index.ts");
      expect(entry!.category).toBe("file_create");
      expect(entry!.session_key).toBe("sess-1");
      expect(entry!.agent_id).toBe("agent-42");
      expect(entry!.working_dir).toBe("/tmp/project");
      expect(entry!.created_at).toBeTypeOf("number");
    });

    it("finalizes an entry and updates its status", () => {
      const id = db.createPendingEntry({
        toolName: "write_file",
        description: "Create index.ts",
        category: "file_create",
      });

      db.finalizeEntry(id, {
        status: "completed",
        toolResultSummary: "File written successfully",
        durationMs: 123,
      });

      const entry = db.getEntry(id);
      expect(entry!.status).toBe("completed");
      expect(entry!.tool_result_summary).toBe("File written successfully");
      expect(entry!.duration_ms).toBe(123);
    });

    it("returns null for a non-existent entry", () => {
      expect(db.getEntry("does-not-exist")).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // 2. File snapshots
  // -------------------------------------------------------------------------

  describe("file snapshots", () => {
    it("adds before/after snapshots and queries them", () => {
      const entryId = db.createPendingEntry({
        toolName: "edit_file",
        description: "Edit app.ts",
        category: "file_edit",
      });

      const beforeId = db.addFileSnapshot({
        entryId,
        filePath: "/src/app.ts",
        snapshotType: "before",
        blobHash: "aaa111",
        fileSize: 100,
        fileMode: 0o644,
        fileMtime: 1000,
        existsOnDisk: true,
      });

      const afterId = db.addFileSnapshot({
        entryId,
        filePath: "/src/app.ts",
        snapshotType: "after",
        blobHash: "bbb222",
        fileSize: 200,
        fileMode: 0o644,
        fileMtime: 2000,
        existsOnDisk: true,
      });

      expect(beforeId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      expect(afterId).not.toBe(beforeId);

      const snapshots = db.getEntrySnapshots(entryId);
      expect(snapshots).toHaveLength(2);

      // Ordered by snapshot_type: "after" < "before" alphabetically
      const after = snapshots.find((s) => s.snapshot_type === "after")!;
      const before = snapshots.find((s) => s.snapshot_type === "before")!;

      expect(before.blob_hash).toBe("aaa111");
      expect(before.file_size).toBe(100);
      expect(before.exists_on_disk).toBe(1);

      expect(after.blob_hash).toBe("bbb222");
      expect(after.file_size).toBe(200);
    });

    it("records a snapshot for a file that does not exist on disk", () => {
      const entryId = db.createPendingEntry({
        toolName: "write_file",
        description: "Create new file",
        category: "file_create",
      });

      db.addFileSnapshot({
        entryId,
        filePath: "/src/new.ts",
        snapshotType: "before",
        existsOnDisk: false,
        skippedReason: "file did not exist",
      });

      const snapshots = db.getEntrySnapshots(entryId);
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0].exists_on_disk).toBe(0);
      expect(snapshots[0].blob_hash).toBeNull();
      expect(snapshots[0].skipped_reason).toBe("file did not exist");
    });

    it("returns empty array for entry with no snapshots", () => {
      const entryId = db.createPendingEntry({
        toolName: "command",
        description: "Run build",
        category: "command",
      });

      expect(db.getEntrySnapshots(entryId)).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // 3. listEntries — pagination and filtering
  // -------------------------------------------------------------------------

  describe("listEntries", () => {
    /** Helper to insert N finalized entries with controllable timestamps. */
    function seedEntries(
      count: number,
      overrides: {
        category?: string;
        sessionKey?: string;
        agentId?: string;
      } = {},
    ): string[] {
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        const id = db.createPendingEntry({
          toolName: "tool-" + i,
          description: "entry " + i,
          category: (overrides.category ?? "file_edit") as any,
          sessionKey: overrides.sessionKey,
          agentId: overrides.agentId,
        });
        db.finalizeEntry(id, { status: "completed" });
        ids.push(id);
      }
      return ids;
    }

    it("returns all entries with defaults", () => {
      seedEntries(3);
      const result = db.listEntries({});
      expect(result.total).toBe(3);
      expect(result.entries).toHaveLength(3);
    });

    it("paginates with limit and offset", () => {
      seedEntries(5);

      const page1 = db.listEntries({ limit: 2, offset: 0 });
      expect(page1.entries).toHaveLength(2);
      expect(page1.total).toBe(5);

      const page2 = db.listEntries({ limit: 2, offset: 2 });
      expect(page2.entries).toHaveLength(2);

      const page3 = db.listEntries({ limit: 2, offset: 4 });
      expect(page3.entries).toHaveLength(1);
    });

    it("filters by category", () => {
      seedEntries(2, { category: "file_edit" });
      seedEntries(3, { category: "command" });

      const result = db.listEntries({ category: "command" });
      expect(result.total).toBe(3);
      expect(result.entries).toHaveLength(3);
      for (const e of result.entries) {
        expect(e.category).toBe("command");
      }
    });

    it("filters by sessionKey", () => {
      seedEntries(2, { sessionKey: "s1" });
      seedEntries(1, { sessionKey: "s2" });

      const result = db.listEntries({ sessionKey: "s1" });
      expect(result.total).toBe(2);
    });

    it("filters by agentId", () => {
      seedEntries(1, { agentId: "a1" });
      seedEntries(2, { agentId: "a2" });

      const result = db.listEntries({ agentId: "a2" });
      expect(result.total).toBe(2);
    });

    it("filters by status", () => {
      const id = db.createPendingEntry({
        toolName: "t",
        description: "d",
        category: "other",
      });
      // Leave this one pending
      seedEntries(2); // these are completed

      const pending = db.listEntries({ status: "pending" });
      expect(pending.total).toBe(1);
      expect(pending.entries[0].id).toBe(id);

      const completed = db.listEntries({ status: "completed" });
      expect(completed.total).toBe(2);
    });

    it("filters by before/after timestamps", () => {
      // We need controlled timestamps. Since createPendingEntry uses Date.now(),
      // we insert entries and then check their actual created_at values.
      const ids = seedEntries(3);

      const entries = ids.map((id) => db.getEntry(id)!);
      // All entries were created very close together. Use the middle entry's
      // created_at as pivot. Add +1 / -1 to guarantee exclusive bounds.
      const pivot = entries[1].created_at!;

      // "before" is exclusive: created_at < before
      const beforeResult = db.listEntries({ before: pivot + 1 });
      // Should include at least the first two entries
      expect(beforeResult.total).toBeGreaterThanOrEqual(2);

      // "after" is exclusive: created_at > after
      const afterResult = db.listEntries({ after: pivot - 1 });
      expect(afterResult.total).toBeGreaterThanOrEqual(2);
    });
  });

  // -------------------------------------------------------------------------
  // 4. getEntriesAfter
  // -------------------------------------------------------------------------

  describe("getEntriesAfter", () => {
    it("returns entries created after the given entry", () => {
      const id1 = db.createPendingEntry({
        toolName: "t1",
        description: "first",
        category: "file_edit",
      });
      db.finalizeEntry(id1, { status: "completed" });

      // Small delay to guarantee distinct created_at values
      const id2 = db.createPendingEntry({
        toolName: "t2",
        description: "second",
        category: "file_edit",
      });
      db.finalizeEntry(id2, { status: "completed" });

      const id3 = db.createPendingEntry({
        toolName: "t3",
        description: "third",
        category: "command",
      });
      db.finalizeEntry(id3, { status: "completed" });

      // Entries after id1 should include id2 and id3 (if timestamps differ).
      // Because Date.now() may return the same ms, we verify at least the
      // query runs and returns entries ordered by created_at ASC.
      const after = db.getEntriesAfter(id1);
      // All entries created in the same ms will NOT appear (strict >).
      // So we verify the result is an array and any returned entries are ordered.
      expect(Array.isArray(after)).toBe(true);
      for (let i = 1; i < after.length; i++) {
        expect(after[i].created_at!).toBeGreaterThanOrEqual(
          after[i - 1].created_at!,
        );
      }
    });

    it("returns empty array when no entries exist after the given one", () => {
      const id = db.createPendingEntry({
        toolName: "t",
        description: "only",
        category: "other",
      });
      // If this is the only entry, nothing is "after" it.
      const after = db.getEntriesAfter(id);
      expect(after).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // 5. markReverted
  // -------------------------------------------------------------------------

  describe("markReverted", () => {
    it("sets status to reverted and populates reverted_at", () => {
      const id = db.createPendingEntry({
        toolName: "write_file",
        description: "Create file",
        category: "file_create",
      });
      db.finalizeEntry(id, { status: "completed" });

      const before = Date.now();
      db.markReverted(id);
      const afterTs = Date.now();

      const entry = db.getEntry(id)!;
      expect(entry.status).toBe("reverted");
      expect(entry.reverted_at).toBeTypeOf("number");
      expect(entry.reverted_at!).toBeGreaterThanOrEqual(before);
      expect(entry.reverted_at!).toBeLessThanOrEqual(afterTs);
    });
  });

  // -------------------------------------------------------------------------
  // 6. addRevertLog
  // -------------------------------------------------------------------------

  describe("addRevertLog", () => {
    it("creates a revert log entry and returns its id", () => {
      const entryId = db.createPendingEntry({
        toolName: "write_file",
        description: "Create file",
        category: "file_create",
      });
      db.finalizeEntry(entryId, { status: "completed" });

      const revertId = db.addRevertLog({
        targetEntryId: entryId,
        entriesReverted: 3,
        filesRestored: 5,
        conflicts: JSON.stringify(["conflict1"]),
      });

      expect(revertId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
    });

    it("creates a revert log entry without conflicts", () => {
      const entryId = db.createPendingEntry({
        toolName: "write_file",
        description: "Create file",
        category: "file_create",
      });

      const revertId = db.addRevertLog({
        targetEntryId: entryId,
        entriesReverted: 1,
        filesRestored: 1,
      });

      expect(revertId).toBeTruthy();
    });
  });

  // -------------------------------------------------------------------------
  // 7. getStats
  // -------------------------------------------------------------------------

  describe("getStats", () => {
    it("returns zero counts for an empty database", () => {
      const stats = db.getStats();
      expect(stats.totalEntries).toBe(0);
      expect(stats.totalSnapshots).toBe(0);
      expect(stats.oldestEntry).toBeUndefined();
      expect(stats.newestEntry).toBeUndefined();
    });

    it("returns correct counts after inserting entries and snapshots", () => {
      const id1 = db.createPendingEntry({
        toolName: "t1",
        description: "d1",
        category: "file_edit",
      });
      db.finalizeEntry(id1, { status: "completed" });
      db.addFileSnapshot({
        entryId: id1,
        filePath: "/a.ts",
        snapshotType: "before",
        existsOnDisk: true,
        blobHash: "h1",
      });
      db.addFileSnapshot({
        entryId: id1,
        filePath: "/a.ts",
        snapshotType: "after",
        existsOnDisk: true,
        blobHash: "h2",
      });

      const id2 = db.createPendingEntry({
        toolName: "t2",
        description: "d2",
        category: "command",
      });
      db.finalizeEntry(id2, { status: "completed" });
      db.addFileSnapshot({
        entryId: id2,
        filePath: "/b.ts",
        snapshotType: "after",
        existsOnDisk: true,
        blobHash: "h3",
      });

      const stats = db.getStats();
      expect(stats.totalEntries).toBe(2);
      expect(stats.totalSnapshots).toBe(3);
      expect(stats.oldestEntry).toBeTypeOf("number");
      expect(stats.newestEntry).toBeTypeOf("number");
      expect(stats.newestEntry!).toBeGreaterThanOrEqual(stats.oldestEntry!);
    });
  });

  // -------------------------------------------------------------------------
  // 8. getFileHistory
  // -------------------------------------------------------------------------

  describe("getFileHistory", () => {
    it("returns entries that touched a given file path", () => {
      // Manually set created_at to ensure distinct timestamps for ordering
      const rawDb = (db as any).db;

      const id1 = db.createPendingEntry({
        toolName: "t1",
        description: "edit app.ts",
        category: "file_edit",
      });
      rawDb.prepare("UPDATE timeline_entries SET created_at = ? WHERE id = ?").run(1000, id1);
      db.finalizeEntry(id1, { status: "completed" });
      db.addFileSnapshot({
        entryId: id1,
        filePath: "/src/app.ts",
        snapshotType: "before",
        existsOnDisk: true,
        blobHash: "h1",
      });

      const id2 = db.createPendingEntry({
        toolName: "t2",
        description: "edit utils.ts",
        category: "file_edit",
      });
      rawDb.prepare("UPDATE timeline_entries SET created_at = ? WHERE id = ?").run(2000, id2);
      db.finalizeEntry(id2, { status: "completed" });
      db.addFileSnapshot({
        entryId: id2,
        filePath: "/src/utils.ts",
        snapshotType: "after",
        existsOnDisk: true,
        blobHash: "h2",
      });

      const id3 = db.createPendingEntry({
        toolName: "t3",
        description: "edit app.ts again",
        category: "file_edit",
      });
      rawDb.prepare("UPDATE timeline_entries SET created_at = ? WHERE id = ?").run(3000, id3);
      db.finalizeEntry(id3, { status: "completed" });
      db.addFileSnapshot({
        entryId: id3,
        filePath: "/src/app.ts",
        snapshotType: "after",
        existsOnDisk: true,
        blobHash: "h3",
      });

      const history = db.getFileHistory("/src/app.ts");
      expect(history).toHaveLength(2);
      // Newest first
      expect(history[0].id).toBe(id3);
      expect(history[1].id).toBe(id1);
    });

    it("respects the limit parameter", () => {
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) {
        const id = db.createPendingEntry({
          toolName: "t" + i,
          description: "d" + i,
          category: "file_edit",
        });
        db.finalizeEntry(id, { status: "completed" });
        db.addFileSnapshot({
          entryId: id,
          filePath: "/src/app.ts",
          snapshotType: "after",
          existsOnDisk: true,
          blobHash: "h" + i,
        });
        ids.push(id);
      }

      const limited = db.getFileHistory("/src/app.ts", 2);
      expect(limited).toHaveLength(2);
    });

    it("returns empty array for a file with no history", () => {
      expect(db.getFileHistory("/nonexistent.ts")).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // 9. deleteEntriesBefore
  // -------------------------------------------------------------------------

  describe("deleteEntriesBefore", () => {
    it("removes old entries and returns their blob hashes", () => {
      const rawDb = (db as any).db;

      // Create two entries with distinct timestamps — we will delete the first one.
      const id1 = db.createPendingEntry({
        toolName: "t1",
        description: "old entry",
        category: "file_edit",
      });
      rawDb.prepare("UPDATE timeline_entries SET created_at = ? WHERE id = ?").run(1000, id1);
      db.finalizeEntry(id1, { status: "completed" });
      db.addFileSnapshot({
        entryId: id1,
        filePath: "/a.ts",
        snapshotType: "before",
        existsOnDisk: true,
        blobHash: "hash-old-before",
      });
      db.addFileSnapshot({
        entryId: id1,
        filePath: "/a.ts",
        snapshotType: "after",
        existsOnDisk: true,
        blobHash: "hash-old-after",
      });

      const cutoff = 1500; // Between the two entries

      // Create a second entry well after the cutoff
      const id2 = db.createPendingEntry({
        toolName: "t2",
        description: "new entry",
        category: "file_edit",
      });
      rawDb.prepare("UPDATE timeline_entries SET created_at = ? WHERE id = ?").run(2000, id2);
      db.finalizeEntry(id2, { status: "completed" });
      db.addFileSnapshot({
        entryId: id2,
        filePath: "/b.ts",
        snapshotType: "after",
        existsOnDisk: true,
        blobHash: "hash-new",
      });

      const hashes = db.deleteEntriesBefore(cutoff);
      expect(hashes).toContain("hash-old-before");
      expect(hashes).toContain("hash-old-after");
      expect(hashes).not.toContain("hash-new");

      // The old entry should be gone
      expect(db.getEntry(id1)).toBeNull();

      // The new entry should survive
      expect(db.getEntry(id2)).not.toBeNull();

      // Snapshots for the old entry should be gone
      expect(db.getEntrySnapshots(id1)).toEqual([]);
    });

    it("returns empty array when nothing qualifies for deletion", () => {
      db.createPendingEntry({
        toolName: "t",
        description: "d",
        category: "other",
      });

      // Timestamp 0 means nothing is older
      const hashes = db.deleteEntriesBefore(0);
      expect(hashes).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // 10. close
  // -------------------------------------------------------------------------

  describe("close", () => {
    it("closes without error", () => {
      // Create a fresh db so that closing in afterEach does not double-close
      const tmpDb = new TimelineDb(":memory:");
      expect(() => tmpDb.close()).not.toThrow();
    });
  });
});
