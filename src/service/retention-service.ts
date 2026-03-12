import type { ContentStore } from "../db/content-store.js";
import type { TimelineDb } from "../db/timeline-db.js";

/**
 * Background service that periodically purges timeline entries (and their
 * blobs) older than the configured retention window.
 *
 * Runs every 6 hours by default. The first run is scheduled 30 seconds after
 * start to avoid slowing down gateway boot.
 */
export function createRetentionService(
  db: TimelineDb,
  contentStore: ContentStore,
  retentionDays: number,
) {
  let timer: ReturnType<typeof setInterval> | null = null;
  let initialTimer: ReturnType<typeof setTimeout> | null = null;

  const SIX_HOURS = 6 * 60 * 60 * 1000;
  const INITIAL_DELAY = 30_000;

  async function purge() {
    if (retentionDays <= 0) return;

    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;

    try {
      const orphanedHashes = db.deleteEntriesBefore(cutoff);

      // Clean up blobs that are no longer referenced
      let blobsRemoved = 0;
      for (const hash of orphanedHashes) {
        try {
          await contentStore.remove(hash);
          blobsRemoved++;
        } catch {
          // Best effort
        }
      }

      if (orphanedHashes.length > 0) {
        console.log(
          `[time-machine] Retention: purged entries older than ${retentionDays}d, removed ${blobsRemoved} blobs`,
        );
      }
    } catch (err) {
      console.error("[time-machine] Retention purge failed:", err);
    }
  }

  return {
    id: "time-machine-retention",

    async start() {
      // Run once after a short delay, then on interval
      initialTimer = setTimeout(() => {
        void purge();
        timer = setInterval(() => void purge(), SIX_HOURS);
      }, INITIAL_DELAY);
    },

    async stop() {
      if (initialTimer) {
        clearTimeout(initialTimer);
        initialTimer = null;
      }
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
