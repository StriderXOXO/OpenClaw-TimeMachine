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

let env: TestEnv;

beforeEach(async () => {
  env = await createTestEnv();
});

afterEach(async () => {
  const key = getLastPendingKey();
  if (key && getPendingEntry(key)) deletePendingEntry(key);
  await cleanupTestEnv(env);
});

describe("after-tool-call hook", () => {
  function makeBeforeHook() {
    return createBeforeToolCallHook(env.db, env.contentStore, []);
  }

  function makeAfterHook() {
    return createAfterToolCallHook(env.db, env.contentStore);
  }

  function makeCtx(toolName: string) {
    return { agentId: "agent-1", sessionKey: "sess-1", toolName };
  }

  async function runBeforeHook(
    filePath: string,
    toolName = "write",
    params?: Record<string, unknown>,
  ) {
    const before = makeBeforeHook();
    const toolParams =
      params ?? (toolName === "bash"
        ? { command: `cat ${filePath}` }
        : { file_path: filePath });
    await before({ toolName, params: toolParams }, makeCtx(toolName));
    return getLastPendingKey();
  }

  it("captures after snapshot and finalizes as completed", async () => {
    const filePath = path.join(env.workspaceDir, "complete.txt");
    await fs.writeFile(filePath, "before content");

    await runBeforeHook(filePath, "edit");

    // Modify file (simulating the tool's action)
    await fs.writeFile(filePath, "after content");

    const afterHook = makeAfterHook();
    await afterHook(
      { toolName: "edit", params: { file_path: filePath }, result: "ok" },
      makeCtx("edit"),
    );

    const key = getLastPendingKey();
    // Pending entry should have been consumed
    expect(getPendingEntry(key)).toBeUndefined();

    // Entry should be finalized
    // We need to find the entry ID - look it up from the DB
    const { entries } = env.db.listEntries({ limit: 1 });
    expect(entries.length).toBe(1);
    expect(entries[0].status).toBe("completed");

    // Should have both before and after snapshots
    const snapshots = env.db.getEntrySnapshots(entries[0].id);
    const afterSnaps = snapshots.filter((s) => s.snapshot_type === "after");
    expect(afterSnaps.length).toBeGreaterThanOrEqual(1);
    expect(afterSnaps[0].blob_hash).not.toBeNull();
  });

  it("finalizes as failed when error present", async () => {
    const filePath = path.join(env.workspaceDir, "fail.txt");
    await fs.writeFile(filePath, "content");

    await runBeforeHook(filePath, "edit");

    const afterHook = makeAfterHook();
    await afterHook(
      {
        toolName: "edit",
        params: { file_path: filePath },
        error: "Something went wrong",
      },
      makeCtx("edit"),
    );

    const { entries } = env.db.listEntries({ limit: 1 });
    expect(entries[0].status).toBe("failed");
    expect(entries[0].tool_result_summary).toMatch(/^Error:/);
  });

  it("captures after snapshot when file was deleted", async () => {
    const filePath = path.join(env.workspaceDir, "todelete.txt");
    await fs.writeFile(filePath, "will be deleted");

    // Use write tool so detectAffectedFiles finds the file via file_path
    await runBeforeHook(filePath, "write");

    // Delete the file (simulating what a tool might do)
    await fs.unlink(filePath);

    const afterHook = makeAfterHook();
    await afterHook(
      { toolName: "write", params: { file_path: filePath }, result: "" },
      makeCtx("write"),
    );

    const { entries } = env.db.listEntries({ limit: 1 });
    const snapshots = env.db.getEntrySnapshots(entries[0].id);
    const afterSnap = snapshots.find((s) => s.snapshot_type === "after");
    expect(afterSnap).toBeDefined();
    expect(afterSnap!.exists_on_disk).toBe(0);
  });

  it("no-ops when no pending entry exists", async () => {
    const afterHook = makeAfterHook();
    // Call without any prior before_tool_call
    await afterHook(
      { toolName: "edit", params: {}, result: "ok" },
      makeCtx("edit"),
    );

    // DB should have no entries
    const { entries } = env.db.listEntries({});
    expect(entries).toHaveLength(0);
  });

  it("cleans up pending entry from Map", async () => {
    const filePath = path.join(env.workspaceDir, "cleanup.txt");
    await fs.writeFile(filePath, "content");

    const key = await runBeforeHook(filePath);
    expect(getPendingEntry(key)).toBeDefined();

    const afterHook = makeAfterHook();
    await afterHook(
      { toolName: "write", params: { file_path: filePath }, result: "ok" },
      makeCtx("write"),
    );

    expect(getPendingEntry(key)).toBeUndefined();
  });

  it("truncates result to 500 chars", async () => {
    const filePath = path.join(env.workspaceDir, "longresult.txt");
    await fs.writeFile(filePath, "content");

    await runBeforeHook(filePath);

    const longResult = "x".repeat(1000);
    const afterHook = makeAfterHook();
    await afterHook(
      { toolName: "write", params: { file_path: filePath }, result: longResult },
      makeCtx("write"),
    );

    const { entries } = env.db.listEntries({ limit: 1 });
    expect(entries[0].tool_result_summary!.length).toBeLessThanOrEqual(500);
  });

  it("handles object results (JSON stringify)", async () => {
    const filePath = path.join(env.workspaceDir, "objresult.txt");
    await fs.writeFile(filePath, "content");

    await runBeforeHook(filePath);

    const afterHook = makeAfterHook();
    await afterHook(
      {
        toolName: "write",
        params: { file_path: filePath },
        result: { output: "hello" },
      },
      makeCtx("write"),
    );

    const { entries } = env.db.listEntries({ limit: 1 });
    expect(entries[0].tool_result_summary).toContain('"output"');
    expect(entries[0].tool_result_summary).toContain("hello");
  });

  it("swallows errors without throwing", async () => {
    const filePath = path.join(env.workspaceDir, "swallow.txt");
    await fs.writeFile(filePath, "content");

    await runBeforeHook(filePath);

    // Close DB to force errors
    env.db.close();

    const afterHook = makeAfterHook();
    await expect(
      afterHook(
        { toolName: "write", params: { file_path: filePath }, result: "ok" },
        makeCtx("write"),
      ),
    ).resolves.toBeUndefined();
  });
});
