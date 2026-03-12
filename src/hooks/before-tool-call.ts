import fs from "node:fs/promises";
import path from "node:path";

import type { ContentStore } from "../db/content-store.js";
import type { TimelineDb } from "../db/timeline-db.js";
import { detectAffectedFiles } from "../analysis/file-detector.js";
import { generateDescription, generateCategory } from "../analysis/description-gen.js";

export type PendingEntry = {
  entryId: string;
  affectedFiles: string[];
};

const pendingEntries = new Map<string, PendingEntry>();

export function makePendingKey(ctx: {
  agentId?: string;
  sessionKey?: string;
  toolName: string;
}): string {
  return `${ctx.agentId ?? ""}:${ctx.sessionKey ?? ""}:${ctx.toolName}:${Date.now()}`;
}

/** Last pending key generated, used by after-tool-call to retrieve */
let lastPendingKey = "";
export function getLastPendingKey(): string {
  return lastPendingKey;
}

export function getPendingEntry(key: string): PendingEntry | undefined {
  return pendingEntries.get(key);
}

export function deletePendingEntry(key: string): void {
  pendingEntries.delete(key);
}

async function captureFileSnapshot(
  filePath: string,
  contentStore: ContentStore,
): Promise<{
  filePath: string;
  existsOnDisk: boolean;
  blobHash: string | null;
  fileSize: number | null;
  fileMode: number | null;
  fileMtime: number | null;
  skippedReason: string | null;
}> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      return {
        filePath,
        existsOnDisk: true,
        blobHash: null,
        fileSize: stat.size,
        fileMode: stat.mode,
        fileMtime: stat.mtimeMs,
        skippedReason: "not_regular_file",
      };
    }

    const stored = await contentStore.store(filePath);
    if (!stored) {
      return {
        filePath,
        existsOnDisk: true,
        blobHash: null,
        fileSize: stat.size,
        fileMode: stat.mode,
        fileMtime: stat.mtimeMs,
        skippedReason: "too_large",
      };
    }

    return {
      filePath,
      existsOnDisk: true,
      blobHash: stored.hash,
      fileSize: stored.size,
      fileMode: stat.mode,
      fileMtime: stat.mtimeMs,
      skippedReason: null,
    };
  } catch {
    // File doesn't exist yet (will be created by the tool)
    return {
      filePath,
      existsOnDisk: false,
      blobHash: null,
      fileSize: null,
      fileMode: null,
      fileMtime: null,
      skippedReason: null,
    };
  }
}

async function getTranscriptByteOffset(ctx: {
  agentId?: string;
  sessionKey?: string;
}): Promise<number | null> {
  // Attempt to find the transcript file and get its current size
  // This is a best-effort approach - the exact path depends on OpenClaw's state dir
  const stateDir =
    process.env.OPENCLAW_STATE_DIR ?? `${process.env.HOME}/.openclaw`;
  if (!ctx.agentId || !ctx.sessionKey) return null;

  const transcriptPath = path.join(
    stateDir,
    "sessions",
    ctx.agentId,
    `${ctx.sessionKey}.transcript`,
  );

  try {
    const stat = await fs.stat(transcriptPath);
    return stat.size;
  } catch {
    return null;
  }
}

export function createBeforeToolCallHook(
  db: TimelineDb,
  contentStore: ContentStore,
  excludePatterns: string[],
) {
  return async (
    event: { toolName: string; params: Record<string, unknown> },
    ctx: { agentId?: string; sessionKey?: string; toolName: string },
  ) => {
    try {
      const { toolName, params } = event;

      // Detect which files will be affected
      const affectedFiles = detectAffectedFiles(toolName, params);

      // Filter out excluded patterns
      const filteredFiles = affectedFiles.filter((f) => {
        return !excludePatterns.some((pattern) => {
          // Simple glob matching: ** matches any path, * matches single segment
          const regex = new RegExp(
            "^" +
              pattern
                .replace(/\*\*/g, "\0")
                .replace(/\*/g, "[^/]*")
                .replace(/\0/g, ".*")
                .replace(/\?/g, ".") +
              "$",
          );
          return regex.test(f);
        });
      });

      // Capture "before" snapshots in parallel
      const snapshots = await Promise.all(
        filteredFiles.map((f) => captureFileSnapshot(f, contentStore)),
      );

      // Get transcript byte offset
      const transcriptOffset = await getTranscriptByteOffset(ctx);

      // Generate human description and category
      const description = generateDescription(toolName, params);
      const category = generateCategory(toolName, params);

      // Create pending entry in DB
      const entryId = db.createPendingEntry({
        agentId: ctx.agentId,
        sessionKey: ctx.sessionKey,
        toolName,
        toolParams: JSON.stringify(params).slice(0, 10000), // Truncate large params
        description,
        category,
        transcriptByteOffset: transcriptOffset ?? undefined,
        workingDir: process.cwd(),
      });

      // Store "before" snapshots
      for (const snap of snapshots) {
        db.addFileSnapshot({
          entryId,
          filePath: snap.filePath,
          snapshotType: "before",
          blobHash: snap.blobHash ?? undefined,
          fileSize: snap.fileSize ?? undefined,
          fileMode: snap.fileMode ?? undefined,
          fileMtime: snap.fileMtime ?? undefined,
          existsOnDisk: snap.existsOnDisk,
          skippedReason: snap.skippedReason ?? undefined,
        });
      }

      // Stash for after_tool_call
      const key = makePendingKey(ctx);
      lastPendingKey = key;
      pendingEntries.set(key, { entryId, affectedFiles: filteredFiles });
    } catch (err) {
      // Never block tool execution - log and continue
      console.error("[time-machine] before_tool_call error:", err);
    }
  };
}
