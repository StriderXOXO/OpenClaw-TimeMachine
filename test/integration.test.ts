import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";

import { createTestEnv, cleanupTestEnv, type TestEnv } from "./test-helpers.js";
import {
  createBeforeToolCallHook,
  getLastPendingKey,
  getPendingEntry,
  deletePendingEntry,
} from "../src/hooks/before-tool-call.js";
import { createAfterToolCallHook } from "../src/hooks/after-tool-call.js";
import { createRpcMethods } from "../src/gateway/rpc-methods.js";

let env: TestEnv;
let rpc: ReturnType<typeof createRpcMethods>;
let beforeHook: ReturnType<typeof createBeforeToolCallHook>;
let afterHook: ReturnType<typeof createAfterToolCallHook>;

function makeCtx(toolName: string) {
  return { agentId: "agent-1", sessionKey: "sess-1", toolName };
}

/**
 * Simulate a complete tool call: before hook → action → after hook.
 */
async function simulateToolCall(
  toolName: string,
  params: Record<string, unknown>,
  action: () => Promise<void>,
  opts?: { error?: string; result?: unknown },
) {
  await beforeHook({ toolName, params }, makeCtx(toolName));
  await action();
  await afterHook(
    {
      toolName,
      params,
      result: opts?.result ?? "ok",
      error: opts?.error,
    },
    makeCtx(toolName),
  );
}

beforeEach(async () => {
  env = await createTestEnv();
  rpc = createRpcMethods(env.db, env.contentStore);
  beforeHook = createBeforeToolCallHook(env.db, env.contentStore, [
    "**/node_modules/**",
  ]);
  afterHook = createAfterToolCallHook(env.db, env.contentStore);
});

afterEach(async () => {
  const key = getLastPendingKey();
  if (key && getPendingEntry(key)) deletePendingEntry(key);
  await cleanupTestEnv(env);
});

describe("integration", () => {
  it("write lifecycle: create → modify → list → get → diff → revert", async () => {
    const filePath = path.join(env.workspaceDir, "lifecycle.txt");

    // Step 1: Create the original file
    await fs.writeFile(filePath, "original content");

    // Step 2: Create anchor entry (read)
    await simulateToolCall(
      "read",
      { file_path: filePath },
      async () => {},
    );

    const anchorList = await rpc["timeMachine.list"]({});
    const anchorId = anchorList.entries[0].id;

    // Step 3: AI modifies the file
    await new Promise((r) => setTimeout(r, 10));
    await simulateToolCall(
      "edit",
      { file_path: filePath },
      async () => {
        await fs.writeFile(filePath, "modified by AI");
      },
    );

    // Verify file was modified
    expect(await fs.readFile(filePath, "utf-8")).toBe("modified by AI");

    // Step 4: List → should see 2 entries
    const list = await rpc["timeMachine.list"]({});
    expect(list.total).toBe(2);

    // Step 5: Get the edit entry
    const editEntry = list.entries[0]; // newest first
    const getResult = await rpc["timeMachine.get"]({ id: editEntry.id });
    expect(getResult.entry.tool_name).toBe("edit");

    // Step 6: Diff shows before/after
    const diff = await rpc["timeMachine.diff"]({ id: editEntry.id });
    expect(diff.diffs.length).toBeGreaterThanOrEqual(1);
    expect(diff.diffs[0].before).toBe("original content");
    expect(diff.diffs[0].after).toBe("modified by AI");

    // Step 7: Revert to anchor
    const revertResult = await rpc["timeMachine.revert"]({
      targetId: anchorId,
    });
    expect(revertResult.success).toBe(true);
    expect(revertResult.filesRestored).toBe(1);

    // Step 8: File restored
    expect(await fs.readFile(filePath, "utf-8")).toBe("original content");
  });

  it("bash rm lifecycle: create → delete → revert → restored", async () => {
    const filePath = path.join(env.workspaceDir, "deleteme.txt");
    await fs.writeFile(filePath, "important data");

    // Anchor
    await simulateToolCall("read", { file_path: filePath }, async () => {});
    const anchorList = await rpc["timeMachine.list"]({});
    const anchorId = anchorList.entries[0].id;

    // AI deletes the file via bash
    await new Promise((r) => setTimeout(r, 10));
    await simulateToolCall(
      "bash",
      { command: `rm ${filePath}` },
      async () => {
        await fs.unlink(filePath);
      },
    );

    // File should be gone
    await expect(fs.access(filePath)).rejects.toThrow();

    // Revert
    const result = await rpc["timeMachine.revert"]({ targetId: anchorId });
    expect(result.success).toBe(true);

    // File should be restored
    expect(await fs.readFile(filePath, "utf-8")).toBe("important data");
  });

  it("new file creation → revert deletes it", async () => {
    const filePath = path.join(env.workspaceDir, "brand-new.txt");

    // Anchor before the file exists
    const anchorId = env.db.createPendingEntry({
      toolName: "read",
      description: "anchor",
      category: "other",
    });
    env.db.finalizeEntry(anchorId, { status: "completed" });

    // AI creates a new file
    await new Promise((r) => setTimeout(r, 10));
    await simulateToolCall(
      "write",
      { file_path: filePath },
      async () => {
        await fs.writeFile(filePath, "brand new content");
      },
    );

    // File exists
    await expect(fs.access(filePath)).resolves.toBeUndefined();

    // Revert should delete it
    const result = await rpc["timeMachine.revert"]({ targetId: anchorId });
    expect(result.success).toBe(true);
    await expect(fs.access(filePath)).rejects.toThrow();
  });

  it("multiple edits → revert all", async () => {
    const fileA = path.join(env.workspaceDir, "multi-a.txt");
    const fileB = path.join(env.workspaceDir, "multi-b.txt");
    await fs.writeFile(fileA, "A original");
    await fs.writeFile(fileB, "B original");

    // Anchor
    const anchorId = env.db.createPendingEntry({
      toolName: "read",
      description: "anchor",
      category: "other",
    });
    env.db.finalizeEntry(anchorId, { status: "completed" });

    // Edit file A
    await new Promise((r) => setTimeout(r, 10));
    await simulateToolCall(
      "edit",
      { file_path: fileA },
      async () => {
        await fs.writeFile(fileA, "A modified");
      },
    );

    // Edit file B
    await new Promise((r) => setTimeout(r, 10));
    await simulateToolCall(
      "edit",
      { file_path: fileB },
      async () => {
        await fs.writeFile(fileB, "B modified");
      },
    );

    // Both modified
    expect(await fs.readFile(fileA, "utf-8")).toBe("A modified");
    expect(await fs.readFile(fileB, "utf-8")).toBe("B modified");

    // Revert both
    const result = await rpc["timeMachine.revert"]({ targetId: anchorId });
    expect(result.success).toBe(true);
    expect(result.entriesReverted).toBe(2);

    expect(await fs.readFile(fileA, "utf-8")).toBe("A original");
    expect(await fs.readFile(fileB, "utf-8")).toBe("B original");
  });

  it("failed tool records error", async () => {
    const filePath = path.join(env.workspaceDir, "fail-test.txt");
    await fs.writeFile(filePath, "content");

    await simulateToolCall(
      "edit",
      { file_path: filePath },
      async () => {},
      { error: "Permission denied" },
    );

    const { entries } = await rpc["timeMachine.list"]({});
    expect(entries[0].status).toBe("failed");
    expect(entries[0].tool_result_summary).toMatch(/^Error:/);
  });

  it("exclude patterns skip snapshots", async () => {
    const nmFile = path.join(
      env.workspaceDir,
      "node_modules",
      "pkg",
      "index.js",
    );
    await fs.mkdir(path.dirname(nmFile), { recursive: true });
    await fs.writeFile(nmFile, "module code");

    await simulateToolCall(
      "write",
      { file_path: nmFile },
      async () => {
        await fs.writeFile(nmFile, "modified module");
      },
    );

    const { entries } = await rpc["timeMachine.list"]({});
    const snapshots = env.db.getEntrySnapshots(entries[0].id);
    expect(snapshots).toHaveLength(0);
  });

  it("stats correct after operations", async () => {
    const f1 = path.join(env.workspaceDir, "stat1.txt");
    const f2 = path.join(env.workspaceDir, "stat2.txt");
    const f3 = path.join(env.workspaceDir, "stat3.txt");

    await fs.writeFile(f1, "a");
    await fs.writeFile(f2, "b");
    await fs.writeFile(f3, "c");

    await simulateToolCall("edit", { file_path: f1 }, async () => {
      await fs.writeFile(f1, "a2");
    });
    await simulateToolCall("edit", { file_path: f2 }, async () => {
      await fs.writeFile(f2, "b2");
    });
    await simulateToolCall("edit", { file_path: f3 }, async () => {
      await fs.writeFile(f3, "c2");
    });

    const stats = await rpc["timeMachine.stats"]();
    expect(stats.totalEntries).toBe(3);
    // Each entry should have 1 before + 1 after snapshot = 2 per entry
    expect(stats.totalSnapshots).toBe(6);
  });

  it("file history returns entries for the same file, newest first", async () => {
    const filePath = path.join(env.workspaceDir, "hist.txt");
    await fs.writeFile(filePath, "v0");

    for (let i = 1; i <= 3; i++) {
      await new Promise((r) => setTimeout(r, 10));
      await simulateToolCall(
        "edit",
        { file_path: filePath },
        async () => {
          await fs.writeFile(filePath, `v${i}`);
        },
      );
    }

    const result = await rpc["timeMachine.fileHistory"]({ filePath });
    expect(result.entries).toHaveLength(3);
    // Verify newest first
    for (let i = 1; i < result.entries.length; i++) {
      expect(result.entries[i - 1].created_at).toBeGreaterThanOrEqual(
        result.entries[i].created_at!,
      );
    }
  });

  it("preview accuracy: anchor + 2 edits", async () => {
    const filePath = path.join(env.workspaceDir, "preview-test.txt");
    await fs.writeFile(filePath, "base");

    // Anchor
    const anchorId = env.db.createPendingEntry({
      toolName: "read",
      description: "anchor",
      category: "other",
    });
    env.db.finalizeEntry(anchorId, { status: "completed" });

    // Edit 1
    await new Promise((r) => setTimeout(r, 10));
    await simulateToolCall(
      "edit",
      { file_path: filePath },
      async () => {
        await fs.writeFile(filePath, "edit1");
      },
    );

    // Edit 2
    await new Promise((r) => setTimeout(r, 10));
    await simulateToolCall(
      "edit",
      { file_path: filePath },
      async () => {
        await fs.writeFile(filePath, "edit2");
      },
    );

    const preview = await rpc["timeMachine.preview"]({ targetId: anchorId });
    expect(preview.entriesToRevert.length).toBe(2);
    expect(preview.filesToRestore.length).toBe(1);
    expect(preview.filesToRestore[0].filePath).toBe(filePath);
  });
});
