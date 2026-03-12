import type { ContentStore } from "../db/content-store.js";
import type { TimelineDb } from "../db/timeline-db.js";
import {
  getLastPendingKey,
  getPendingEntry,
  deletePendingEntry,
} from "./before-tool-call.js";

async function captureAfterSnapshot(
  filePath: string,
  entryId: string,
  db: TimelineDb,
  contentStore: ContentStore,
): Promise<void> {
  try {
    const fs = await import("node:fs/promises");
    const stat = await fs.stat(filePath);

    if (!stat.isFile()) {
      db.addFileSnapshot({
        entryId,
        filePath,
        snapshotType: "after",
        existsOnDisk: true,
        fileSize: stat.size,
        fileMode: stat.mode,
        fileMtime: stat.mtimeMs,
        skippedReason: "not_regular_file",
      });
      return;
    }

    const stored = await contentStore.store(filePath);
    db.addFileSnapshot({
      entryId,
      filePath,
      snapshotType: "after",
      blobHash: stored?.hash,
      fileSize: stored?.size ?? stat.size,
      fileMode: stat.mode,
      fileMtime: stat.mtimeMs,
      existsOnDisk: true,
      skippedReason: stored ? undefined : "too_large",
    });
  } catch {
    // File was deleted by the tool (e.g., rm command)
    db.addFileSnapshot({
      entryId,
      filePath,
      snapshotType: "after",
      existsOnDisk: false,
    });
  }
}

function summarizeResult(result: unknown): string {
  if (result === null || result === undefined) return "";
  const str = typeof result === "string" ? result : JSON.stringify(result);
  return str.slice(0, 500);
}

export function createAfterToolCallHook(
  db: TimelineDb,
  contentStore: ContentStore,
) {
  return async (
    event: {
      toolName: string;
      params: Record<string, unknown>;
      result?: unknown;
      error?: string;
      durationMs?: number;
    },
    _ctx: { agentId?: string; sessionKey?: string; toolName: string },
  ) => {
    try {
      const key = getLastPendingKey();
      const pending = getPendingEntry(key);
      if (!pending) return;
      deletePendingEntry(key);

      const { entryId, affectedFiles } = pending;

      // Capture "after" snapshots for all affected files
      await Promise.all(
        affectedFiles.map((filePath) =>
          captureAfterSnapshot(filePath, entryId, db, contentStore),
        ),
      );

      // Finalize the entry
      db.finalizeEntry(entryId, {
        status: event.error ? "failed" : "completed",
        toolResultSummary: event.error
          ? `Error: ${event.error.slice(0, 200)}`
          : summarizeResult(event.result),
        durationMs: event.durationMs,
      });
    } catch (err) {
      console.error("[time-machine] after_tool_call error:", err);
    }
  };
}
