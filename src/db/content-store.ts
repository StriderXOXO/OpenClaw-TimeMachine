import { createHash } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzip, gzip } from "node:zlib";
import { promisify } from "node:util";

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

export interface StoreResult {
  hash: string;
  size: number;
}

export class ContentStore {
  private readonly blobDir: string;
  private readonly maxSizeBytes: number;

  constructor(blobDir: string, maxSizeMb: number) {
    this.blobDir = blobDir;
    this.maxSizeBytes = maxSizeMb * 1024 * 1024;
  }

  /**
   * Read a file, compute its SHA-256, gzip-compress, and store under
   * `<blobDir>/<first2hex>/<fullhash>`. Deduplicates: skips write when the
   * blob already exists. Returns null if the file exceeds `maxSizeMb` or
   * cannot be read.
   */
  async store(filePath: string): Promise<StoreResult | null> {
    let content: Buffer;
    try {
      content = await readFile(filePath);
    } catch {
      return null;
    }

    if (content.length > this.maxSizeBytes) {
      return null;
    }

    const hash = this.hashBuffer(content);
    const blobPath = this.blobPath(hash);

    if (!this.hasAtPath(blobPath)) {
      const dir = join(this.blobDir, hash.slice(0, 2));
      await mkdir(dir, { recursive: true });

      const compressed = await gzipAsync(content);
      await writeFile(blobPath, compressed);
    }

    return { hash, size: content.length };
  }

  /**
   * Retrieve and decompress a previously stored blob.
   * Throws if the blob does not exist or cannot be decompressed.
   */
  async retrieve(hash: string): Promise<Buffer> {
    const blobPath = this.blobPath(hash);
    const compressed = await readFile(blobPath);
    const decompressed = await gunzipAsync(compressed);
    return Buffer.from(decompressed);
  }

  /**
   * Check whether a blob with the given hash exists in the store.
   */
  has(hash: string): boolean {
    return this.hasAtPath(this.blobPath(hash));
  }

  /**
   * Remove a blob from the store. No-op if the blob does not exist.
   */
  async remove(hash: string): Promise<void> {
    const blobPath = this.blobPath(hash);
    try {
      await rm(blobPath);
    } catch (err: unknown) {
      if (isNodeError(err) && err.code === "ENOENT") {
        return;
      }
      throw err;
    }
  }

  /**
   * Compute the SHA-256 hash of a file without storing it.
   * Uses streaming to handle large files efficiently.
   */
  async computeHash(filePath: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const hash = createHash("sha256");
      const stream = createReadStream(filePath);
      stream.on("data", (chunk) => hash.update(chunk));
      stream.on("end", () => resolve(hash.digest("hex")));
      stream.on("error", reject);
    });
  }

  // -----------------------------------------------------------------------
  // Private helpers
  // -----------------------------------------------------------------------

  private blobPath(hash: string): string {
    return join(this.blobDir, hash.slice(0, 2), hash);
  }

  private hashBuffer(data: Buffer): string {
    return createHash("sha256").update(data).digest("hex");
  }

  /** Synchronous existence check so `has()` can remain sync. */
  private hasAtPath(blobPath: string): boolean {
    try {
      statSync(blobPath);
      return true;
    } catch {
      return false;
    }
  }
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function isNodeError(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err;
}
