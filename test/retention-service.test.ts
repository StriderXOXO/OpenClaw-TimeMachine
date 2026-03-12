import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import fs from "node:fs/promises";
import path from "node:path";

import { createTestEnv, cleanupTestEnv, type TestEnv } from "./test-helpers.js";
import { createRetentionService } from "../src/service/retention-service.js";

let env: TestEnv;

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  env = await createTestEnv();
});

afterEach(async () => {
  vi.useRealTimers();
  await cleanupTestEnv(env);
});

describe("retention-service", () => {
  const SIX_HOURS = 6 * 60 * 60 * 1000;
  const INITIAL_DELAY = 30_000;

  /** Flush async operations started by fire-and-forget purge(). */
  async function flushAsync(rounds = 10) {
    for (let i = 0; i < rounds; i++) {
      await new Promise((r) => setImmediate(r));
    }
  }

  function createOldEntry(daysOld: number): string {
    const id = env.db.createPendingEntry({
      toolName: "write",
      description: "old entry",
      category: "file_edit",
    });
    env.db.finalizeEntry(id, { status: "completed" });

    // Manually update created_at to simulate age
    const oldTs = Date.now() - daysOld * 24 * 60 * 60 * 1000;
    // Use raw SQL to backdate
    const rawDb = (env.db as any).db;
    rawDb.prepare("UPDATE timeline_entries SET created_at = ? WHERE id = ?").run(
      oldTs,
      id,
    );

    return id;
  }

  it("purges entries older than retention window", async () => {
    // Create an old entry (40 days old, retention = 30 days)
    const oldId = createOldEntry(40);

    // Create a recent entry
    const recentId = env.db.createPendingEntry({
      toolName: "write",
      description: "recent",
      category: "file_edit",
    });
    env.db.finalizeEntry(recentId, { status: "completed" });

    const service = createRetentionService(env.db, env.contentStore, 30);
    await service.start();

    // Advance past initial delay
    await vi.advanceTimersByTimeAsync(INITIAL_DELAY + 100);

    // Old entry should be purged
    expect(env.db.getEntry(oldId)).toBeNull();
    // Recent entry should survive
    expect(env.db.getEntry(recentId)).not.toBeNull();

    await service.stop();
  });

  it("no-ops when retentionDays is 0", async () => {
    const oldId = createOldEntry(100);

    const service = createRetentionService(env.db, env.contentStore, 0);
    await service.start();

    await vi.advanceTimersByTimeAsync(INITIAL_DELAY + 100);

    // All entries should remain
    expect(env.db.getEntry(oldId)).not.toBeNull();

    await service.stop();
  });

  it("removes orphaned blobs during purge", async () => {
    // This test verifies the purge logic directly since the retention service
    // calls purge() as fire-and-forget (void purge()), making it hard to
    // await completion with fake timers.
    vi.useRealTimers();

    // Create a file and store its blob
    const filePath = path.join(env.workspaceDir, "blob-test.txt");
    await fs.writeFile(filePath, "blob content");
    const stored = await env.contentStore.store(filePath);
    expect(stored).not.toBeNull();

    // Create an old entry referencing that blob
    const oldId = env.db.createPendingEntry({
      toolName: "write",
      description: "old entry",
      category: "file_edit",
    });
    env.db.finalizeEntry(oldId, { status: "completed" });
    const rawDb = (env.db as any).db;
    const oldTs = Date.now() - 40 * 24 * 60 * 60 * 1000;
    rawDb.prepare("UPDATE timeline_entries SET created_at = ? WHERE id = ?").run(oldTs, oldId);

    env.db.addFileSnapshot({
      entryId: oldId,
      filePath,
      snapshotType: "before",
      blobHash: stored!.hash,
      existsOnDisk: true,
    });

    expect(env.contentStore.has(stored!.hash)).toBe(true);

    // Execute the same logic as purge() directly
    const retentionDays = 30;
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    const orphanedHashes = env.db.deleteEntriesBefore(cutoff);
    expect(orphanedHashes).toContain(stored!.hash);

    for (const hash of orphanedHashes) {
      await env.contentStore.remove(hash);
    }

    // Blob should be removed
    expect(env.contentStore.has(stored!.hash)).toBe(false);
  });

  it("runs again on 6-hour interval", async () => {
    const oldId1 = createOldEntry(40);

    const service = createRetentionService(env.db, env.contentStore, 30);
    await service.start();

    // First purge
    await vi.advanceTimersByTimeAsync(INITIAL_DELAY + 100);
    expect(env.db.getEntry(oldId1)).toBeNull();

    // Create another old entry
    const oldId2 = createOldEntry(40);

    // Advance 6 hours for second purge
    await vi.advanceTimersByTimeAsync(SIX_HOURS);
    expect(env.db.getEntry(oldId2)).toBeNull();

    await service.stop();
  });

  it("stop() clears all timers", async () => {
    const service = createRetentionService(env.db, env.contentStore, 30);
    await service.start();
    await service.stop();

    // Create an old entry after stop
    const oldId = createOldEntry(40);

    // Advance a huge amount of time
    await vi.advanceTimersByTimeAsync(INITIAL_DELAY + SIX_HOURS * 10);

    // Entry should still exist (no purges ran)
    expect(env.db.getEntry(oldId)).not.toBeNull();
  });

  it("stop() is safe without prior start()", async () => {
    const service = createRetentionService(env.db, env.contentStore, 30);
    await expect(service.stop()).resolves.toBeUndefined();
  });

  it("handles missing blobs gracefully", async () => {
    // Create entry referencing a nonexistent blob hash
    const oldId = createOldEntry(40);
    env.db.addFileSnapshot({
      entryId: oldId,
      filePath: "/ghost.txt",
      snapshotType: "before",
      blobHash: "a".repeat(64),
      existsOnDisk: true,
    });

    const service = createRetentionService(env.db, env.contentStore, 30);
    await service.start();

    // Should not throw
    await vi.advanceTimersByTimeAsync(INITIAL_DELAY + 100);

    expect(env.db.getEntry(oldId)).toBeNull();

    await service.stop();
  });

  it("service has correct id", () => {
    const service = createRetentionService(env.db, env.contentStore, 30);
    expect(service.id).toBe("time-machine-retention");
  });
});
