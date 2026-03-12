import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";

import {
  createTestEnv,
  cleanupTestEnv,
  seedEntryWithSnapshots,
  type TestEnv,
} from "./test-helpers.js";
import { createRpcMethods } from "../src/gateway/rpc-methods.js";

let env: TestEnv;
let rpc: ReturnType<typeof createRpcMethods>;

beforeEach(async () => {
  env = await createTestEnv();
  rpc = createRpcMethods(env.db, env.contentStore);
});

afterEach(async () => {
  await cleanupTestEnv(env);
});

describe("RPC methods", () => {
  // ---------------------------------------------------------------------------
  // timeMachine.list
  // ---------------------------------------------------------------------------
  describe("timeMachine.list", () => {
    it("returns empty result for empty DB", async () => {
      const result = await rpc["timeMachine.list"]({});
      expect(result.total).toBe(0);
      expect(result.entries).toHaveLength(0);
    });

    it("returns entries with default pagination", async () => {
      const f = path.join(env.workspaceDir, "list1.txt");
      await seedEntryWithSnapshots(env.db, env.contentStore, f, null, "content");
      const f2 = path.join(env.workspaceDir, "list2.txt");
      await seedEntryWithSnapshots(env.db, env.contentStore, f2, null, "content2");

      const result = await rpc["timeMachine.list"]({});
      expect(result.total).toBe(2);
      expect(result.entries).toHaveLength(2);
    });

    it("filters by sessionKey and category", async () => {
      // Create entries with different session keys
      const id1 = env.db.createPendingEntry({
        toolName: "write",
        description: "d1",
        category: "file_create",
        sessionKey: "s1",
      });
      env.db.finalizeEntry(id1, { status: "completed" });

      const id2 = env.db.createPendingEntry({
        toolName: "bash",
        description: "d2",
        category: "command",
        sessionKey: "s2",
      });
      env.db.finalizeEntry(id2, { status: "completed" });

      const bySession = await rpc["timeMachine.list"]({ sessionKey: "s1" });
      expect(bySession.total).toBe(1);

      const byCategory = await rpc["timeMachine.list"]({
        category: "command",
      });
      expect(byCategory.total).toBe(1);
    });

    it("respects limit and offset", async () => {
      for (let i = 0; i < 5; i++) {
        const id = env.db.createPendingEntry({
          toolName: "t" + i,
          description: "d" + i,
          category: "file_edit",
        });
        env.db.finalizeEntry(id, { status: "completed" });
      }

      const page1 = await rpc["timeMachine.list"]({ limit: 2, offset: 0 });
      expect(page1.entries).toHaveLength(2);
      expect(page1.total).toBe(5);

      const page2 = await rpc["timeMachine.list"]({ limit: 2, offset: 2 });
      expect(page2.entries).toHaveLength(2);
    });
  });

  // ---------------------------------------------------------------------------
  // timeMachine.get
  // ---------------------------------------------------------------------------
  describe("timeMachine.get", () => {
    it("returns entry + snapshots + reversibility", async () => {
      const filePath = path.join(env.workspaceDir, "get-test.txt");
      const entryId = await seedEntryWithSnapshots(
        env.db,
        env.contentStore,
        filePath,
        "before",
        "after",
      );

      const result = await rpc["timeMachine.get"]({ id: entryId });
      expect(result.entry).toBeDefined();
      expect(result.entry.id).toBe(entryId);
      expect(result.fileSnapshots).toBeDefined();
      expect(result.fileSnapshots.length).toBeGreaterThanOrEqual(2);
      expect(result.reversible).toBeDefined();
      expect(result.reversible.reversible).toBe(true);
    });

    it("returns error for missing ID", async () => {
      const result = await rpc["timeMachine.get"]({ id: "nonexistent" });
      expect(result.error).toBe("Entry not found");
    });

    it("marks git push as irreversible", async () => {
      const id = env.db.createPendingEntry({
        toolName: "bash",
        description: "push code",
        category: "command",
        toolParams: JSON.stringify({ command: "git push origin main" }),
      });
      env.db.finalizeEntry(id, { status: "completed" });

      const result = await rpc["timeMachine.get"]({ id });
      expect(result.reversible.reversible).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // timeMachine.diff
  // ---------------------------------------------------------------------------
  describe("timeMachine.diff", () => {
    it("returns before/after content strings", async () => {
      const filePath = path.join(env.workspaceDir, "diff-test.txt");
      const entryId = await seedEntryWithSnapshots(
        env.db,
        env.contentStore,
        filePath,
        "hello world",
        "hello modified",
      );

      const result = await rpc["timeMachine.diff"]({ id: entryId });
      expect(result.diffs).toBeDefined();
      expect(result.diffs.length).toBeGreaterThanOrEqual(1);
      expect(result.diffs[0].before).toBe("hello world");
      expect(result.diffs[0].after).toBe("hello modified");
      expect(result.diffs[0].isBinary).toBe(false);
    });

    it("handles missing blobs gracefully", async () => {
      const id = env.db.createPendingEntry({
        toolName: "write",
        description: "d",
        category: "file_edit",
      });
      env.db.addFileSnapshot({
        entryId: id,
        filePath: "/foo.txt",
        snapshotType: "before",
        blobHash: "nonexistent_hash",
        existsOnDisk: true,
      });
      env.db.finalizeEntry(id, { status: "completed" });

      const result = await rpc["timeMachine.diff"]({ id });
      expect(result.diffs[0].before).toBeNull();
    });

    it("detects binary content (null bytes)", async () => {
      const filePath = path.join(env.workspaceDir, "binary.bin");
      const binaryContent = Buffer.from([0x00, 0x01, 0x02, 0x03]);
      await fs.writeFile(filePath, binaryContent);

      const stored = await env.contentStore.store(filePath);

      const id = env.db.createPendingEntry({
        toolName: "write",
        description: "d",
        category: "file_edit",
      });
      env.db.addFileSnapshot({
        entryId: id,
        filePath,
        snapshotType: "before",
        blobHash: stored!.hash,
        existsOnDisk: true,
      });
      env.db.finalizeEntry(id, { status: "completed" });

      const result = await rpc["timeMachine.diff"]({ id });
      expect(result.diffs[0].isBinary).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // timeMachine.preview
  // ---------------------------------------------------------------------------
  describe("timeMachine.preview", () => {
    it("returns preview with entries and files to restore", async () => {
      const filePath = path.join(env.workspaceDir, "preview.txt");

      // Anchor entry
      const anchorId = env.db.createPendingEntry({
        toolName: "read",
        description: "anchor",
        category: "other",
      });
      env.db.finalizeEntry(anchorId, { status: "completed" });

      // Modification after anchor
      await new Promise((r) => setTimeout(r, 10));
      await seedEntryWithSnapshots(
        env.db,
        env.contentStore,
        filePath,
        "original",
        "changed",
      );

      const result = await rpc["timeMachine.preview"]({
        targetId: anchorId,
      });
      expect(result.targetEntry).toBeDefined();
      expect(result.entriesToRevert.length).toBeGreaterThanOrEqual(1);
      expect(result.filesToRestore.length).toBeGreaterThanOrEqual(1);
    });

    it("returns error for missing entry", async () => {
      const result = await rpc["timeMachine.preview"]({
        targetId: "missing",
      });
      expect(result.error).toBe("Entry not found");
    });
  });

  // ---------------------------------------------------------------------------
  // timeMachine.revert
  // ---------------------------------------------------------------------------
  describe("timeMachine.revert", () => {
    it("restores files on disk", async () => {
      const filePath = path.join(env.workspaceDir, "revert-rpc.txt");
      await fs.writeFile(filePath, "original");

      // Anchor
      const anchorId = env.db.createPendingEntry({
        toolName: "read",
        description: "anchor",
        category: "other",
      });
      env.db.finalizeEntry(anchorId, { status: "completed" });

      // Modification
      await new Promise((r) => setTimeout(r, 10));
      await seedEntryWithSnapshots(
        env.db,
        env.contentStore,
        filePath,
        "original",
        "modified",
      );

      const result = await rpc["timeMachine.revert"]({
        targetId: anchorId,
      });
      expect(result.success).toBe(true);
      expect(result.filesRestored).toBe(1);

      const content = await fs.readFile(filePath, "utf-8");
      expect(content).toBe("original");
    });

    it("returns error for missing target", async () => {
      const result = await rpc["timeMachine.revert"]({
        targetId: "nonexistent",
      });
      expect(result.error).toBeDefined();
    });

    it("uses default backup conflict resolution", async () => {
      const filePath = path.join(env.workspaceDir, "conflict-rpc.txt");
      await fs.writeFile(filePath, "original");

      const anchorId = env.db.createPendingEntry({
        toolName: "read",
        description: "anchor",
        category: "other",
      });
      env.db.finalizeEntry(anchorId, { status: "completed" });

      await new Promise((r) => setTimeout(r, 10));
      await seedEntryWithSnapshots(
        env.db,
        env.contentStore,
        filePath,
        "original",
        "ai-changed",
      );

      // Simulate user modification after AI (conflict)
      await fs.writeFile(filePath, "user-modified");

      const result = await rpc["timeMachine.revert"]({ targetId: anchorId });
      expect(result.success).toBe(true);
      // Should have created a backup
      const backupPath = path.join(
        env.workspaceDir,
        "conflict-rpc.timemachine-backup.txt",
      );
      const backupExists = await fs
        .access(backupPath)
        .then(() => true)
        .catch(() => false);
      expect(backupExists).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // timeMachine.stats
  // ---------------------------------------------------------------------------
  describe("timeMachine.stats", () => {
    it("returns correct counts", async () => {
      const f1 = path.join(env.workspaceDir, "s1.txt");
      const f2 = path.join(env.workspaceDir, "s2.txt");
      const f3 = path.join(env.workspaceDir, "s3.txt");

      await seedEntryWithSnapshots(env.db, env.contentStore, f1, null, "a");
      await seedEntryWithSnapshots(env.db, env.contentStore, f2, null, "b");
      await seedEntryWithSnapshots(env.db, env.contentStore, f3, null, "c");

      const stats = await rpc["timeMachine.stats"]();
      expect(stats.totalEntries).toBe(3);
      expect(stats.totalSnapshots).toBe(6); // 2 per entry (before + after)
      expect(stats.oldestEntry).toBeDefined();
      expect(stats.newestEntry).toBeDefined();
    });
  });

  // ---------------------------------------------------------------------------
  // timeMachine.fileHistory
  // ---------------------------------------------------------------------------
  describe("timeMachine.fileHistory", () => {
    it("returns matching entries", async () => {
      const filePath = path.join(env.workspaceDir, "history.txt");

      await seedEntryWithSnapshots(
        env.db,
        env.contentStore,
        filePath,
        null,
        "v1",
      );
      await seedEntryWithSnapshots(
        env.db,
        env.contentStore,
        filePath,
        "v1",
        "v2",
      );
      await seedEntryWithSnapshots(
        env.db,
        env.contentStore,
        filePath,
        "v2",
        "v3",
      );

      // Different file
      const otherFile = path.join(env.workspaceDir, "other.txt");
      await seedEntryWithSnapshots(
        env.db,
        env.contentStore,
        otherFile,
        null,
        "other",
      );

      const result = await rpc["timeMachine.fileHistory"]({
        filePath,
      });
      expect(result.entries).toHaveLength(3);
    });

    it("respects limit param", async () => {
      const filePath = path.join(env.workspaceDir, "limited.txt");
      for (let i = 0; i < 5; i++) {
        await seedEntryWithSnapshots(
          env.db,
          env.contentStore,
          filePath,
          i === 0 ? null : `v${i - 1}`,
          `v${i}`,
        );
      }

      const result = await rpc["timeMachine.fileHistory"]({
        filePath,
        limit: 2,
      });
      expect(result.entries).toHaveLength(2);
    });
  });
});
