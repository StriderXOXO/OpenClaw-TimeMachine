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

let env: TestEnv;

beforeEach(async () => {
  env = await createTestEnv();
});

afterEach(async () => {
  // Clean up any pending entries left by tests
  const key = getLastPendingKey();
  if (key) deletePendingEntry(key);
  await cleanupTestEnv(env);
});

describe("before-tool-call hook", () => {
  function makeHook(excludes: string[] = []) {
    return createBeforeToolCallHook(env.db, env.contentStore, excludes);
  }

  function makeCtx(toolName: string) {
    return { agentId: "agent-1", sessionKey: "sess-1", toolName };
  }

  it("creates a pending entry in the DB", async () => {
    const hook = makeHook();
    const filePath = path.join(env.workspaceDir, "test.txt");
    await fs.writeFile(filePath, "hello");

    await hook(
      { toolName: "write", params: { file_path: filePath } },
      makeCtx("write"),
    );

    const key = getLastPendingKey();
    const pending = getPendingEntry(key);
    expect(pending).toBeDefined();
    expect(pending!.entryId).toBeTruthy();

    const entry = env.db.getEntry(pending!.entryId);
    expect(entry).not.toBeNull();
    expect(entry!.status).toBe("pending");
  });

  it("captures before snapshot when file exists", async () => {
    const hook = makeHook();
    const filePath = path.join(env.workspaceDir, "existing.txt");
    await fs.writeFile(filePath, "original content");

    await hook(
      { toolName: "edit", params: { file_path: filePath } },
      makeCtx("edit"),
    );

    const key = getLastPendingKey();
    const pending = getPendingEntry(key);
    const snapshots = env.db.getEntrySnapshots(pending!.entryId);
    const beforeSnap = snapshots.find((s) => s.snapshot_type === "before");

    expect(beforeSnap).toBeDefined();
    expect(beforeSnap!.exists_on_disk).toBe(1);
    expect(beforeSnap!.blob_hash).not.toBeNull();
  });

  it("captures before snapshot when file does not exist", async () => {
    const hook = makeHook();
    const filePath = path.join(env.workspaceDir, "nonexistent.txt");

    await hook(
      { toolName: "write", params: { file_path: filePath } },
      makeCtx("write"),
    );

    const key = getLastPendingKey();
    const pending = getPendingEntry(key);
    const snapshots = env.db.getEntrySnapshots(pending!.entryId);
    const beforeSnap = snapshots.find((s) => s.snapshot_type === "before");

    expect(beforeSnap).toBeDefined();
    expect(beforeSnap!.exists_on_disk).toBe(0);
    expect(beforeSnap!.blob_hash).toBeNull();
  });

  it("filters excluded patterns", async () => {
    const hook = makeHook(["**/node_modules/**"]);
    const filePath = path.join(
      env.workspaceDir,
      "node_modules",
      "pkg",
      "index.js",
    );
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, "module");

    await hook(
      { toolName: "write", params: { file_path: filePath } },
      makeCtx("write"),
    );

    const key = getLastPendingKey();
    const pending = getPendingEntry(key);
    const snapshots = env.db.getEntrySnapshots(pending!.entryId);
    expect(snapshots).toHaveLength(0);
  });

  it("handles multiple files from bash command", async () => {
    const hook = makeHook();
    const fileA = path.join(env.workspaceDir, "a.txt");
    const fileB = path.join(env.workspaceDir, "b.txt");
    await fs.writeFile(fileA, "content a");
    await fs.writeFile(fileB, "content b");

    await hook(
      { toolName: "bash", params: { command: `rm ${fileA} ${fileB}` } },
      makeCtx("bash"),
    );

    const key = getLastPendingKey();
    const pending = getPendingEntry(key);
    const snapshots = env.db.getEntrySnapshots(pending!.entryId);
    const beforeSnaps = snapshots.filter((s) => s.snapshot_type === "before");
    expect(beforeSnaps.length).toBe(2);
  });

  it("truncates large tool_params at 10000 chars", async () => {
    const hook = makeHook();
    const filePath = path.join(env.workspaceDir, "big.txt");
    await fs.writeFile(filePath, "x");

    const largeContent = "x".repeat(20000);
    await hook(
      { toolName: "write", params: { file_path: filePath, content: largeContent } },
      makeCtx("write"),
    );

    const key = getLastPendingKey();
    const pending = getPendingEntry(key);
    const entry = env.db.getEntry(pending!.entryId);
    expect(entry!.tool_params!.length).toBeLessThanOrEqual(10000);
  });

  it("generates correct description and category", async () => {
    const hook = makeHook();
    const filePath = path.join(env.workspaceDir, "myfile.txt");

    await hook(
      { toolName: "write", params: { file_path: filePath } },
      makeCtx("write"),
    );

    const key = getLastPendingKey();
    const pending = getPendingEntry(key);
    const entry = env.db.getEntry(pending!.entryId);
    expect(entry!.description).toContain("myfile.txt");
    expect(entry!.category).toBe("file_create");
  });

  it("stores pending entry in Map and deletePendingEntry removes it", async () => {
    const hook = makeHook();
    const filePath = path.join(env.workspaceDir, "map-test.txt");
    await fs.writeFile(filePath, "content");

    await hook(
      { toolName: "write", params: { file_path: filePath } },
      makeCtx("write"),
    );

    const key = getLastPendingKey();
    expect(getPendingEntry(key)).toBeDefined();

    deletePendingEntry(key);
    expect(getPendingEntry(key)).toBeUndefined();
  });

  it("swallows errors without throwing", async () => {
    const hook = makeHook();
    // Close the DB to force errors
    env.db.close();

    // Should not throw
    await expect(
      hook(
        { toolName: "write", params: { file_path: "/some/file.txt" } },
        makeCtx("write"),
      ),
    ).resolves.toBeUndefined();
  });
});
