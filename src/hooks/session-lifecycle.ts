import type { TimelineDb } from "../db/timeline-db.js";

export function createSessionStartHook(_db: TimelineDb) {
  return async (
    _event: { sessionId: string; resumedFrom?: string },
    _ctx: { agentId?: string; sessionId: string },
  ) => {
    // Could be used for session-scoped cleanup or initialization
    // Currently a no-op placeholder for future use
  };
}

export function createSessionEndHook(_db: TimelineDb) {
  return async (
    _event: { sessionId: string; messageCount: number; durationMs?: number },
    _ctx: { agentId?: string; sessionId: string },
  ) => {
    // Could log session summary stats
    // Currently a no-op placeholder for future use
  };
}
