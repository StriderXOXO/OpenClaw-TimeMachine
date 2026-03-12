import fs from "node:fs/promises";
import path from "node:path";

/**
 * Revert the session transcript by truncating it to the byte offset
 * recorded before the target tool call.
 *
 * Safety: Always creates a backup of the full transcript before truncation.
 */
export async function revertTranscript(
  agentId: string,
  sessionKey: string,
  byteOffset: number,
  stateDir?: string,
): Promise<{ success: boolean; backupPath?: string; error?: string }> {
  const baseDir =
    stateDir ??
    process.env.OPENCLAW_STATE_DIR ??
    `${process.env.HOME}/.openclaw`;
  const transcriptPath = path.join(
    baseDir,
    "sessions",
    agentId,
    `${sessionKey}.transcript`,
  );

  try {
    // Check if transcript exists
    const stat = await fs.stat(transcriptPath);
    if (stat.size <= byteOffset) {
      // Nothing to truncate
      return { success: true };
    }

    // Create backup
    const timestamp = Date.now();
    const backupPath = `${transcriptPath}.pre-revert-${timestamp}`;
    await fs.copyFile(transcriptPath, backupPath);

    // Truncate to the recorded offset
    const handle = await fs.open(transcriptPath, "r+");
    await handle.truncate(byteOffset);
    await handle.close();

    return { success: true, backupPath };
  } catch (err) {
    return {
      success: false,
      error: `Failed to revert transcript: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
