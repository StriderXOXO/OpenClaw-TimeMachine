import type { ConflictInfo, ConflictResolution } from "./revert-engine.js";

export type ConflictChoice = {
  filePath: string;
  resolution: ConflictResolution;
};

/**
 * Given a list of conflicts and per-file resolution choices,
 * build a resolution map. Files not in choices default to the fallback.
 */
export function resolveConflicts(
  conflicts: ConflictInfo[],
  choices: ConflictChoice[],
  fallback: ConflictResolution = "backup",
): Map<string, ConflictResolution> {
  const map = new Map<string, ConflictResolution>();

  for (const conflict of conflicts) {
    const choice = choices.find((c) => c.filePath === conflict.filePath);
    map.set(conflict.filePath, choice?.resolution ?? fallback);
  }

  return map;
}

/**
 * Determine if an action is reversible based on its category and tool.
 * External effects (git push, API calls, etc.) cannot be undone.
 */
export function isActionReversible(
  toolName: string,
  params: Record<string, unknown>,
): { reversible: boolean; reason?: string } {
  const command =
    typeof params.command === "string" ? params.command : "";

  // Check for known irreversible commands
  const irreversiblePatterns = [
    { pattern: /\bgit\s+push\b/, reason: "Git push cannot be undone" },
    { pattern: /\bcurl\s.*-X\s*(POST|PUT|DELETE|PATCH)\b/i, reason: "HTTP mutation sent to external service" },
    { pattern: /\bsendmail\b|\bmail\s/, reason: "Email was sent" },
    {
      pattern: /\bdocker\s+(push|rm|rmi)\b/,
      reason: "Docker registry operation",
    },
    { pattern: /\bnpm\s+publish\b/, reason: "Package published to registry" },
    { pattern: /\baws\s+.*\b(delete|remove|terminate)\b/i, reason: "AWS resource modification" },
  ];

  for (const { pattern, reason } of irreversiblePatterns) {
    if (pattern.test(command)) {
      return { reversible: false, reason };
    }
  }

  // Message-type tools are not reversible
  if (
    toolName.toLowerCase().includes("send") ||
    toolName.toLowerCase().includes("message")
  ) {
    return { reversible: false, reason: "Messages sent cannot be unsent" };
  }

  return { reversible: true };
}
