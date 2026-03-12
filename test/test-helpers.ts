import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

import { TimelineDb } from "../src/db/timeline-db.js";
import { ContentStore } from "../src/db/content-store.js";

export interface TestEnv {
  tmpDir: string;
  dbPath: string;
  blobDir: string;
  workspaceDir: string;
  db: TimelineDb;
  contentStore: ContentStore;
}

/**
 * Create a self-contained test environment with temp dirs, DB, and content store.
 */
export async function createTestEnv(): Promise<TestEnv> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "tm-test-"));
  const dbPath = path.join(tmpDir, "timeline.db");
  const blobDir = path.join(tmpDir, "blobs");
  const workspaceDir = path.join(tmpDir, "workspace");

  await fs.mkdir(blobDir, { recursive: true });
  await fs.mkdir(workspaceDir, { recursive: true });

  const db = new TimelineDb(dbPath);
  const contentStore = new ContentStore(blobDir, 50);

  return { tmpDir, dbPath, blobDir, workspaceDir, db, contentStore };
}

/**
 * Tear down a test environment: close DB and remove all temp files.
 */
export async function cleanupTestEnv(env: TestEnv): Promise<void> {
  env.db.close();
  await fs.rm(env.tmpDir, { recursive: true, force: true });
}

/**
 * Seed a timeline entry with before/after snapshots for a file.
 * Writes both contents to temp files, stores blobs, and returns the entry ID.
 */
export async function seedEntryWithSnapshots(
  db: TimelineDb,
  contentStore: ContentStore,
  filePath: string,
  beforeContent: string | null,
  afterContent: string,
): Promise<string> {
  const entryId = db.createPendingEntry({
    toolName: "write",
    description: `Edit ${path.basename(filePath)}`,
    category: "file_edit",
  });

  // "before" snapshot
  if (beforeContent !== null) {
    const tmpBefore = filePath + "._before_tmp";
    await fs.writeFile(tmpBefore, beforeContent);
    const result = await contentStore.store(tmpBefore);
    await fs.unlink(tmpBefore);

    db.addFileSnapshot({
      entryId,
      filePath,
      snapshotType: "before",
      blobHash: result?.hash ?? undefined,
      fileSize: Buffer.byteLength(beforeContent),
      existsOnDisk: true,
    });
  } else {
    db.addFileSnapshot({
      entryId,
      filePath,
      snapshotType: "before",
      existsOnDisk: false,
    });
  }

  // Write "after" content to actual file path
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, afterContent);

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
