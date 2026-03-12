import fs from "node:fs/promises";
import path from "node:path";

import type { ContentStore } from "../db/content-store.js";
import type { TimelineDb, TimelineEntry, FileSnapshot } from "../db/timeline-db.js";

export type ConflictInfo = {
  filePath: string;
  reason: string;
  currentHash: string | null;
  expectedAfterHash: string | null;
};

export type RevertPreview = {
  targetEntry: TimelineEntry;
  entriesToRevert: TimelineEntry[];
  filesToRestore: Array<{
    filePath: string;
    action: "restore" | "delete" | "skip";
    beforeExists: boolean;
  }>;
  potentialConflicts: ConflictInfo[];
};

export type ConflictResolution = "force" | "skip" | "backup";

export type RevertResult = {
  success: boolean;
  entriesReverted: number;
  filesRestored: number;
  conflicts: ConflictInfo[];
  error?: string;
};

export class RevertEngine {
  constructor(
    private db: TimelineDb,
    private contentStore: ContentStore,
  ) {}

  /**
   * Preview what a revert would do without making changes.
   */
  async preview(targetEntryId: string): Promise<RevertPreview | null> {
    const targetEntry = this.db.getEntry(targetEntryId);
    if (!targetEntry) return null;

    const entriesToRevert = this.db.getEntriesAfter(targetEntryId);
    const filesToRestore: RevertPreview["filesToRestore"] = [];
    const potentialConflicts: ConflictInfo[] = [];

    // Collect all files affected by entries to revert
    const seenFiles = new Set<string>();
    for (const entry of entriesToRevert) {
      const snapshots = this.db.getEntrySnapshots(entry.id);
      const beforeSnaps = snapshots.filter((s) => s.snapshot_type === "before");
      const afterSnaps = snapshots.filter((s) => s.snapshot_type === "after");

      for (const beforeSnap of beforeSnaps) {
        if (seenFiles.has(beforeSnap.file_path)) continue;
        seenFiles.add(beforeSnap.file_path);

        const afterSnap = afterSnaps.find(
          (a) => a.file_path === beforeSnap.file_path,
        );

        // Check for conflicts: is the file currently different from the "after" snapshot?
        const conflict = await this.detectConflict(
          beforeSnap.file_path,
          afterSnap,
        );
        if (conflict) {
          potentialConflicts.push(conflict);
        }

        filesToRestore.push({
          filePath: beforeSnap.file_path,
          action: beforeSnap.exists_on_disk ? "restore" : "delete",
          beforeExists: !!beforeSnap.exists_on_disk,
        });
      }
    }

    return {
      targetEntry,
      entriesToRevert,
      filesToRestore,
      potentialConflicts,
    };
  }

  /**
   * Execute a revert to the given entry point.
   */
  async revert(
    targetEntryId: string,
    conflictResolution: ConflictResolution = "backup",
  ): Promise<RevertResult> {
    const preview = await this.preview(targetEntryId);
    if (!preview) {
      return {
        success: false,
        entriesReverted: 0,
        filesRestored: 0,
        conflicts: [],
        error: "Target entry not found",
      };
    }

    const { entriesToRevert, potentialConflicts } = preview;
    const resolvedConflicts: ConflictInfo[] = [];
    let filesRestored = 0;

    // Process entries in reverse chronological order (newest first)
    // But we need to restore the EARLIEST "before" state for each file
    const fileRestoreMap = new Map<
      string,
      { beforeSnap: FileSnapshot; entryId: string }
    >();

    // Walk entries from oldest to newest to find the first "before" for each file
    const sortedEntries = [...entriesToRevert].sort(
      (a, b) => (a.created_at ?? 0) - (b.created_at ?? 0),
    );
    for (const entry of sortedEntries) {
      const snapshots = this.db.getEntrySnapshots(entry.id);
      const beforeSnaps = snapshots.filter((s) => s.snapshot_type === "before");
      for (const snap of beforeSnaps) {
        if (!fileRestoreMap.has(snap.file_path)) {
          fileRestoreMap.set(snap.file_path, {
            beforeSnap: snap,
            entryId: entry.id,
          });
        }
      }
    }

    // Restore files
    for (const [filePath, { beforeSnap }] of fileRestoreMap) {
      const conflict = potentialConflicts.find(
        (c) => c.filePath === filePath,
      );

      if (conflict) {
        if (conflictResolution === "skip") {
          resolvedConflicts.push(conflict);
          continue;
        }
        if (conflictResolution === "backup") {
          await this.backupCurrentFile(filePath);
        }
        // "force" falls through to restore
        resolvedConflicts.push(conflict);
      }

      try {
        if (!beforeSnap.exists_on_disk) {
          // File didn't exist before - delete it
          await fs.unlink(filePath).catch(() => {});
        } else if (beforeSnap.blob_hash) {
          // Restore from blob
          const content = await this.contentStore.retrieve(beforeSnap.blob_hash);
          await fs.mkdir(path.dirname(filePath), { recursive: true });
          await fs.writeFile(filePath, content);

          // Restore permissions and timestamps
          if (beforeSnap.file_mode != null) {
            await fs.chmod(filePath, beforeSnap.file_mode & 0o777).catch(() => {});
          }
          if (beforeSnap.file_mtime != null) {
            const mtime = new Date(beforeSnap.file_mtime);
            await fs.utimes(filePath, mtime, mtime).catch(() => {});
          }
        }
        filesRestored++;
      } catch (err) {
        console.error(
          `[time-machine] Failed to restore ${filePath}:`,
          err,
        );
      }
    }

    // Mark all reverted entries
    for (const entry of entriesToRevert) {
      this.db.markReverted(entry.id);
    }

    // Log the revert
    this.db.addRevertLog({
      targetEntryId,
      entriesReverted: entriesToRevert.length,
      filesRestored,
      conflicts:
        resolvedConflicts.length > 0
          ? JSON.stringify(resolvedConflicts)
          : undefined,
    });

    return {
      success: true,
      entriesReverted: entriesToRevert.length,
      filesRestored,
      conflicts: resolvedConflicts,
    };
  }

  private async detectConflict(
    filePath: string,
    afterSnapshot: FileSnapshot | undefined,
  ): Promise<ConflictInfo | null> {
    if (!afterSnapshot) return null;

    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) return null;

      // If the after snapshot says file doesn't exist but it does now, conflict
      if (!afterSnapshot.exists_on_disk) {
        return {
          filePath,
          reason: "File exists but was expected to be deleted",
          currentHash: null,
          expectedAfterHash: null,
        };
      }

      // Compare current hash with after snapshot hash
      if (afterSnapshot.blob_hash) {
        const currentHash =
          await this.contentStore.computeHash(filePath);
        if (currentHash !== afterSnapshot.blob_hash) {
          return {
            filePath,
            reason: "File was modified after the AI touched it",
            currentHash,
            expectedAfterHash: afterSnapshot.blob_hash,
          };
        }
      }
    } catch {
      // File doesn't exist now
      if (afterSnapshot.exists_on_disk) {
        return {
          filePath,
          reason: "File was deleted but expected to exist",
          currentHash: null,
          expectedAfterHash: afterSnapshot.blob_hash,
        };
      }
    }

    return null;
  }

  private async backupCurrentFile(filePath: string): Promise<void> {
    try {
      const ext = path.extname(filePath);
      const base = filePath.slice(0, -ext.length || undefined);
      const backupPath = `${base}.timemachine-backup${ext}`;
      await fs.copyFile(filePath, backupPath);
    } catch {
      // Best effort
    }
  }
}
