import { mkdtemp, rm, writeFile, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { ContentStore } from "../src/db/content-store.js";

describe("ContentStore", () => {
  let tempDir: string;
  let blobDir: string;
  let fixtureDir: string;
  let store: ContentStore;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "content-store-test-"));
    blobDir = join(tempDir, "blobs");
    fixtureDir = join(tempDir, "fixtures");
    await mkdir(blobDir, { recursive: true });
    await mkdir(fixtureDir, { recursive: true });
    store = new ContentStore(blobDir, 1); // 1 MB max
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("stores a file and retrieves content that matches the original", async () => {
    const content = "hello world";
    const filePath = join(fixtureDir, "hello.txt");
    await writeFile(filePath, content);

    const result = await store.store(filePath);
    expect(result).not.toBeNull();
    expect(result!.hash).toBeTypeOf("string");
    expect(result!.hash.length).toBe(64); // SHA-256 hex
    expect(result!.size).toBe(Buffer.byteLength(content));

    const retrieved = await store.retrieve(result!.hash);
    expect(retrieved.toString()).toBe(content);
  });

  it("deduplicates: storing the same content twice returns the same hash and blob exists once", async () => {
    const content = "duplicate me";
    const file1 = join(fixtureDir, "a.txt");
    const file2 = join(fixtureDir, "b.txt");
    await writeFile(file1, content);
    await writeFile(file2, content);

    const result1 = await store.store(file1);
    const result2 = await store.store(file2);

    expect(result1).not.toBeNull();
    expect(result2).not.toBeNull();
    expect(result1!.hash).toBe(result2!.hash);
    expect(result1!.size).toBe(result2!.size);

    // Verify that only one blob file exists under the shard directory
    const shardDir = join(blobDir, result1!.hash.slice(0, 2));
    const files = await readdir(shardDir);
    expect(files).toHaveLength(1);
    expect(files[0]).toBe(result1!.hash);
  });

  it("returns null when file exceeds maxSizeMb", async () => {
    // Store is configured with 1 MB max. Create a file slightly over that.
    const overSized = Buffer.alloc(1024 * 1024 + 1, "x");
    const filePath = join(fixtureDir, "large.bin");
    await writeFile(filePath, overSized);

    const result = await store.store(filePath);
    expect(result).toBeNull();
  });

  it("retrieve() throws on a missing hash", async () => {
    const fakeHash = "0".repeat(64);
    await expect(store.retrieve(fakeHash)).rejects.toThrow();
  });

  it("has() returns true for a stored blob and false for a missing one", async () => {
    const filePath = join(fixtureDir, "exists.txt");
    await writeFile(filePath, "check me");

    const fakeHash = "f".repeat(64);
    expect(store.has(fakeHash)).toBe(false);

    const result = await store.store(filePath);
    expect(result).not.toBeNull();
    expect(store.has(result!.hash)).toBe(true);
  });

  it("remove() deletes the blob so has() returns false and retrieve() throws", async () => {
    const filePath = join(fixtureDir, "removable.txt");
    await writeFile(filePath, "delete me");

    const result = await store.store(filePath);
    expect(result).not.toBeNull();
    expect(store.has(result!.hash)).toBe(true);

    await store.remove(result!.hash);

    expect(store.has(result!.hash)).toBe(false);
    await expect(store.retrieve(result!.hash)).rejects.toThrow();
  });

  it("computeHash() returns a consistent SHA-256 hex hash", async () => {
    const content = "hash consistency check";
    const filePath = join(fixtureDir, "hashme.txt");
    await writeFile(filePath, content);

    const hash1 = await store.computeHash(filePath);
    const hash2 = await store.computeHash(filePath);

    expect(hash1).toBe(hash2);
    expect(hash1).toBeTypeOf("string");
    expect(hash1.length).toBe(64);

    // The hash from computeHash should match the hash returned by store()
    const result = await store.store(filePath);
    expect(result).not.toBeNull();
    expect(result!.hash).toBe(hash1);
  });

  it("store() returns null for a non-existent file", async () => {
    const result = await store.store(join(fixtureDir, "does-not-exist.txt"));
    expect(result).toBeNull();
  });
});
