import type { TimelineDb } from "../db/timeline-db.js";
import type { ContentStore } from "../db/content-store.js";
import { RevertEngine, type ConflictResolution } from "../revert/revert-engine.js";
import { revertTranscript } from "../revert/transcript-revert.js";
import { isActionReversible } from "../revert/conflict-resolver.js";

/**
 * Create all Time Machine gateway RPC method handlers.
 * Each returns a handler compatible with OpenClaw's registerGatewayMethod.
 */
export function createRpcMethods(
  db: TimelineDb,
  contentStore: ContentStore,
) {
  const revertEngine = new RevertEngine(db, contentStore);

  return {
    "timeMachine.list": async (params: {
      sessionKey?: string;
      agentId?: string;
      category?: string;
      limit?: number;
      offset?: number;
      before?: number;
      after?: number;
    }) => {
      return db.listEntries({
        sessionKey: params.sessionKey,
        agentId: params.agentId,
        category: params.category,
        limit: params.limit ?? 50,
        offset: params.offset ?? 0,
        before: params.before,
        after: params.after,
      });
    },

    "timeMachine.get": async (params: { id: string }) => {
      const entry = db.getEntry(params.id);
      if (!entry) return { error: "Entry not found" };

      const fileSnapshots = db.getEntrySnapshots(params.id);
      const reversible = isActionReversible(
        entry.tool_name,
        entry.tool_params ? JSON.parse(entry.tool_params) : {},
      );

      return { entry, fileSnapshots, reversible };
    },

    "timeMachine.diff": async (params: {
      id: string;
      fileIndex?: number;
    }) => {
      const snapshots = db.getEntrySnapshots(params.id);
      const beforeSnaps = snapshots.filter((s) => s.snapshot_type === "before");
      const afterSnaps = snapshots.filter((s) => s.snapshot_type === "after");

      const diffs: Array<{
        filePath: string;
        before: string | null;
        after: string | null;
        isBinary: boolean;
      }> = [];

      const indices =
        params.fileIndex != null
          ? [params.fileIndex]
          : beforeSnaps.map((_, i) => i);

      for (const i of indices) {
        const before = beforeSnaps[i];
        if (!before) continue;

        const after = afterSnaps.find((a) => a.file_path === before.file_path);

        let beforeContent: string | null = null;
        let afterContent: string | null = null;
        let isBinary = false;

        if (before.blob_hash) {
          try {
            const buf = await contentStore.retrieve(before.blob_hash);
            if (isLikelyBinary(buf)) {
              isBinary = true;
            } else {
              beforeContent = buf.toString("utf-8");
            }
          } catch {
            // Blob missing
          }
        }

        if (after?.blob_hash && !isBinary) {
          try {
            const buf = await contentStore.retrieve(after.blob_hash);
            if (isLikelyBinary(buf)) {
              isBinary = true;
              afterContent = null;
              beforeContent = null;
            } else {
              afterContent = buf.toString("utf-8");
            }
          } catch {
            // Blob missing
          }
        }

        diffs.push({
          filePath: before.file_path,
          before: beforeContent,
          after: afterContent,
          isBinary,
        });
      }

      return { diffs };
    },

    "timeMachine.preview": async (params: { targetId: string }) => {
      const preview = await revertEngine.preview(params.targetId);
      if (!preview) return { error: "Entry not found" };
      return preview;
    },

    "timeMachine.revert": async (params: {
      targetId: string;
      conflictResolution?: ConflictResolution;
    }) => {
      const entry = db.getEntry(params.targetId);
      if (!entry) return { error: "Entry not found" };

      const result = await revertEngine.revert(
        params.targetId,
        params.conflictResolution ?? "backup",
      );

      // Also revert transcript if we have the offset
      if (
        result.success &&
        entry.transcript_byte_offset != null &&
        entry.agent_id &&
        entry.session_key
      ) {
        await revertTranscript(
          entry.agent_id,
          entry.session_key,
          entry.transcript_byte_offset,
        );
      }

      return result;
    },

    "timeMachine.stats": async () => {
      return db.getStats();
    },

    "timeMachine.fileHistory": async (params: {
      filePath: string;
      limit?: number;
    }) => {
      return {
        entries: db.getFileHistory(params.filePath, params.limit ?? 50),
      };
    },
  };
}

function isLikelyBinary(buf: Buffer): boolean {
  // Check first 8KB for null bytes
  const checkLen = Math.min(buf.length, 8192);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}
