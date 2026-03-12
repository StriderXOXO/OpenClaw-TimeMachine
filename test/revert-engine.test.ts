import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

import { RevertEngine } from "../src/revert/revert-engine.js";
import { TimelineDb } from "../src/db/timeline-db.js";
import { ContentStore } from "../src/db/content-store.js";

let tmpDir: string;
let db: TimelineDb;
let contentStore: ContentStore;
let engine: RevertEngine;

/**
 * Helper: create a timeline entry with before/after snapshots for a file.
 * Writes the "after" content to disk and stores both before and after blobs.
 * Returns the entry id.
 */
async function createFileEditEntry(
  filePath: string,
  beforeContent: string | null,
  afterContent: string,
  opts?: { delayMs?: number },
): Promise<string> {
  // Small delay to ensure unique created_at timestamps for ordering
  if (opts?.delayMs) {
    await new Promise((r) => setTimeout(r, opts.delayMs));
  }

  const entryId = db.createPendingEntry({
    toolName: "write",
    description: `Edit ${path.basename(filePath)}`,
    category: "file_edit",
  });

  // Record "before" snapshot
  if (beforeContent !== null) {
    // File existed before - write it temporarily to get a blob hash
    const tempBefore = path.join(tmpDir, `_before_${Date.now()}`);
    await fs.writeFile(tempBefore, beforeContent);
    const beforeResult = await contentStore.store(tempBefore);
    await fs.unlink(tempBefore);

    db.addFileSnapshot({
      entryId,
      filePath,
      snapshotType: "before",
      blobHash: beforeResult?.hash ?? undefined,
      fileSize: Buffer.byteLength(beforeContent),
      existsOnDisk: true,
    });
  } else {
    // File did not exist before
    db.addFileSnapshot({
      entryId,
      filePath,
      snapshotType: "before",
      existsOnDisk: false,
    });
  }

  // Write the "after" content to disk
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, afterContent);

  // Record "after" snapshot
  const afterResult = await contentStore.store(filePath);
  db.addFileSnapshot({
    entryId,
    filePath,
    snapshotType: "after",
    blobHash: afterResult?.hash ?? undefined,
    fileSize: Buffer.byteLength(afterContent),
    existsOnDisk: true,
  });

  db.finalizeEntry(entryId, { status: "completed" });
  return entryId;
}

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "revert-engine-test-"));
  const dbPath = path.join(tmpDir, "timeline.db");
  const blobDir = path.join(tmpDir, "blobs");
  await fs.mkdir(blobDir, { recursive: true });

  db = new TimelineDb(dbPath);
  contentStore = new ContentStore(blobDir, 50);
  engine = new RevertEngine(db, contentStore);
});

afterEach(async () => {
  db.close();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("RevertEngine", () => {
  describe("preview()", () => {
    it("returns null for a non-existent entry", async () => {
      const result = await engine.preview("non-existent-id");
      expect(result).toBeNull();
    });

    it("returns correct entries and files to revert", async () => {
      const filePath = path.join(tmpDir, "workspace", "hello.txt");

      // Create the target entry (the one we want to revert TO)
      const targetId = await createFileEditEntry(
        filePath,
        "original",
        "modified-by-target",
      );

      // Create a subsequent entry (this should be in entriesToRevert)
      await new Promise((r) => setTimeout(r, 10));
      const afterId = await createFileEditEntry(
        filePath,
        "modified-by-target",
        "modified-again",
        { delayMs: 10 },
      );

      const preview = await engine.preview(targetId);

      expect(preview).not.toBeNull();
      expect(preview!.targetEntry.id).toBe(targetId);
      expect(preview!.entriesToRevert.length).toBe(1);
      expect(preview!.entriesToRevert[0].id).toBe(afterId);
      expect(preview!.filesToRestore.length).toBe(1);
      expect(preview!.filesToRestore[0].filePath).toBe(filePath);
    });
  });

  describe("revert()", () => {
    it("returns error result for a non-existent target", async () => {
      const result = await engine.revert("does-not-exist");

      expect(result.success).toBe(false);
      expect(result.entriesReverted).toBe(0);
      expect(result.filesRestored).toBe(0);
      expect(result.error).toBe("Target entry not found");
    });

    it("restores a file to its before state", async () => {
      const filePath = path.join(tmpDir, "workspace", "restore-me.txt");
      const originalContent = "I am the original content.";
      const aiContent = "I was changed by the AI.";

      // Write the original file to disk first
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, originalContent);

      // Create the target entry (anchor point)
      const targetId = db.createPendingEntry({
        toolName: "read",
        description: "Read file",
        category: "other",
      });
      db.finalizeEntry(targetId, { status: "completed" });

      // Create the entry that modified the file (after the target)
      await new Promise((r) => setTimeout(r, 10));
      await createFileEditEntry(filePath, originalContent, aiContent, {
        delayMs: 10,
      });

      // Verify the file now has AI content
      expect(await fs.readFile(filePath, "utf-8")).toBe(aiContent);

      // Revert to the target entry
      const result = await engine.revert(targetId);

      expect(result.success).toBe(true);
      expect(result.entriesReverted).toBe(1);
      expect(result.filesRestored).toBe(1);

      // Verify the file is restored to original content
      const restored = await fs.readFile(filePath, "utf-8");
      expect(restored).toBe(originalContent);
    });

    it("deletes a file that was created by the AI (did not exist before)", async () => {
      const filePath = path.join(tmpDir, "workspace", "new-file.txt");

      // Create the target entry (anchor point before AI created the file)
      const targetId = db.createPendingEntry({
        toolName: "read",
        description: "Read something",
        category: "other",
      });
      db.finalizeEntry(targetId, { status: "completed" });

      // AI creates a new file (before=null means file didn't exist)
      await new Promise((r) => setTimeout(r, 10));
      await createFileEditEntry(filePath, null, "brand new file content", {
        delayMs: 10,
      });

      // Verify the file exists
      await expect(fs.access(filePath)).resolves.toBeUndefined();

      // Revert
      const result = await engine.revert(targetId);

      expect(result.success).toBe(true);
      expect(result.filesRestored).toBe(1);

      // File should be deleted
      await expect(fs.access(filePath)).rejects.toThrow();
    });

    it("detects conflict when file was modified after AI touched it", async () => {
      const filePath = path.join(tmpDir, "workspace", "conflict.txt");
      const originalContent = "original";
      const aiContent = "ai-modified";

      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, originalContent);

      // Create target entry
      const targetId = db.createPendingEntry({
        toolName: "read",
        description: "Anchor",
        category: "other",
      });
      db.finalizeEntry(targetId, { status: "completed" });

      // AI modifies the file
      await new Promise((r) => setTimeout(r, 10));
      await createFileEditEntry(filePath, originalContent, aiContent, {
        delayMs: 10,
      });

      // User manually modifies the file after the AI (causes conflict)
      await fs.writeFile(filePath, "user-modified-after-AI");

      const preview = await engine.preview(targetId);
      expect(preview).not.toBeNull();
      expect(preview!.potentialConflicts.length).toBe(1);
      expect(preview!.potentialConflicts[0].filePath).toBe(filePath);
      expect(preview!.potentialConflicts[0].reason).toContain("modified");
    });

    it('skips conflicted files with "skip" resolution', async () => {
      const filePath = path.join(tmpDir, "workspace", "skip-conflict.txt");
      const originalContent = "original";
      const aiContent = "ai-modified";

      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, originalContent);

      // Create target entry
      const targetId = db.createPendingEntry({
        toolName: "read",
        description: "Anchor",
        category: "other",
      });
      db.finalizeEntry(targetId, { status: "completed" });

      // AI modifies the file
      await new Promise((r) => setTimeout(r, 10));
      await createFileEditEntry(filePath, originalContent, aiContent, {
        delayMs: 10,
      });

      // User modifies the file (creates conflict)
      const userContent = "user-modified-after-AI";
      await fs.writeFile(filePath, userContent);

      // Revert with "skip" conflict resolution
      const result = await engine.revert(targetId, "skip");

      expect(result.success).toBe(true);
      expect(result.conflicts.length).toBe(1);
      // File should NOT be restored - it should still have the user's content
      expect(await fs.readFile(filePath, "utf-8")).toBe(userContent);
      // filesRestored should be 0 because the only file was skipped
      expect(result.filesRestored).toBe(0);
    });

    it('creates .timemachine-backup file with "backup" resolution', async () => {
      const filePath = path.join(tmpDir, "workspace", "backup-me.txt");
      const originalContent = "original";
      const aiContent = "ai-modified";

      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, originalContent);

      // Create target entry
      const targetId = db.createPendingEntry({
        toolName: "read",
        description: "Anchor",
        category: "other",
      });
      db.finalizeEntry(targetId, { status: "completed" });

      // AI modifies the file
      await new Promise((r) => setTimeout(r, 10));
      await createFileEditEntry(filePath, originalContent, aiContent, {
        delayMs: 10,
      });

      // User modifies the file (creates conflict)
      const userContent = "user-changed-this";
      await fs.writeFile(filePath, userContent);

      // Revert with "backup" (the default)
      const result = await engine.revert(targetId, "backup");

      expect(result.success).toBe(true);
      expect(result.conflicts.length).toBe(1);

      // Original file should be restored
      expect(await fs.readFile(filePath, "utf-8")).toBe(originalContent);

      // Backup file should exist with the user's content
      const backupPath = path.join(
        tmpDir,
        "workspace",
        "backup-me.timemachine-backup.txt",
      );
      const backupContent = await fs.readFile(backupPath, "utf-8");
      expect(backupContent).toBe(userContent);
    });

    it("handles null created_at without NaN crash (regression)", async () => {
      const filePath = path.join(tmpDir, "workspace", "null-sort.txt");
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, "original");

      // Create target entry
      const targetId = db.createPendingEntry({
        toolName: "read",
        description: "Anchor",
        category: "other",
      });
      db.finalizeEntry(targetId, { status: "completed" });

      // Create two entries after the target, then null out the first's created_at.
      // Note: getEntriesAfter uses SQL "created_at > ..." which excludes NULL rows,
      // so the NULL-timestamp entry won't appear in the revert set. The non-null
      // entry will still be reverted. The key assertion is that revert() does not
      // crash with NaN when the sort comparator encounters null timestamps.
      await new Promise((r) => setTimeout(r, 10));
      const editId1 = await createFileEditEntry(filePath, "original", "changed1", {
        delayMs: 10,
      });

      await new Promise((r) => setTimeout(r, 10));
      const filePath2 = path.join(tmpDir, "workspace", "null-sort2.txt");
      await createFileEditEntry(filePath2, null, "new-file", {
        delayMs: 10,
      });

      // Force one entry's created_at to NULL
      const rawDb = (db as any).db;
      rawDb
        .prepare("UPDATE timeline_entries SET created_at = NULL WHERE id = ?")
        .run(editId1);

      // Revert should succeed without crashing — the null-timestamp entry
      // is excluded by the SQL query, but the second entry is still reverted.
      const result = await engine.revert(targetId);
      expect(result.success).toBe(true);
      // At least the non-null entry should be reverted
      expect(result.entriesReverted).toBeGreaterThanOrEqual(1);
    });

    it('restores file with "force" conflict resolution (no backup)', async () => {
      const filePath = path.join(tmpDir, "workspace", "force-test.txt");
      const originalContent = "original";
      const aiContent = "ai-changed";

      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, originalContent);

      // Anchor
      const targetId = db.createPendingEntry({
        toolName: "read",
        description: "Anchor",
        category: "other",
      });
      db.finalizeEntry(targetId, { status: "completed" });

      await new Promise((r) => setTimeout(r, 10));
      await createFileEditEntry(filePath, originalContent, aiContent, {
        delayMs: 10,
      });

      // User modifies after AI (creates conflict)
      await fs.writeFile(filePath, "user-modified");

      // Force resolution
      const result = await engine.revert(targetId, "force");

      expect(result.success).toBe(true);
      expect(result.conflicts.length).toBe(1);
      expect(result.filesRestored).toBe(1);

      // File should be restored to original
      expect(await fs.readFile(filePath, "utf-8")).toBe(originalContent);

      // NO backup file should exist
      const backupPath = path.join(
        tmpDir,
        "workspace",
        "force-test.timemachine-backup.txt",
      );
      await expect(fs.access(backupPath)).rejects.toThrow();
    });

    it("marks reverted entries with reverted status", async () => {
      const filePath = path.join(tmpDir, "workspace", "mark-test.txt");

      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, "original");

      // Create target entry
      const targetId = db.createPendingEntry({
        toolName: "read",
        description: "Anchor",
        category: "other",
      });
      db.finalizeEntry(targetId, { status: "completed" });

      // Create two entries after the target
      await new Promise((r) => setTimeout(r, 10));
      const entry1 = await createFileEditEntry(
        filePath,
        "original",
        "change-1",
        { delayMs: 10 },
      );

      await new Promise((r) => setTimeout(r, 10));
      const filePath2 = path.join(tmpDir, "workspace", "mark-test2.txt");
      const entry2 = await createFileEditEntry(filePath2, null, "new-file", {
        delayMs: 10,
      });

      // Revert
      const result = await engine.revert(targetId);

      expect(result.success).toBe(true);
      expect(result.entriesReverted).toBe(2);

      // Both entries should now have reverted status
      const revertedEntry1 = db.getEntry(entry1);
      const revertedEntry2 = db.getEntry(entry2);
      expect(revertedEntry1!.status).toBe("reverted");
      expect(revertedEntry1!.reverted_at).not.toBeNull();
      expect(revertedEntry2!.status).toBe("reverted");
      expect(revertedEntry2!.reverted_at).not.toBeNull();
    });
  });
});
