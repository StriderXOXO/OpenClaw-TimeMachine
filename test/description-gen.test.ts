import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

import {
  shortenPath,
  generateCategory,
  getActionIcon,
  generateDescription,
} from "../src/analysis/description-gen.js";

const HOME = os.homedir();

describe("description-gen", () => {
  // ---------------------------------------------------------------------------
  // shortenPath
  // ---------------------------------------------------------------------------
  describe("shortenPath", () => {
    it("replaces $HOME with ~", () => {
      const result = shortenPath(`${HOME}/projects/foo.ts`);
      expect(result).toBe("~/projects/foo.ts");
    });

    it("preserves short paths without $HOME", () => {
      expect(shortenPath("/usr/local/bin/node")).toBe("/usr/local/bin/node");
    });

    it("truncates paths longer than 80 chars with ...", () => {
      const long =
        "/very/long/path/" + "a".repeat(30) + "/nested/" + "b".repeat(30) + "/file.ts";
      const result = shortenPath(long);
      expect(result.length).toBeLessThanOrEqual(78); // 15 + 3 + 60
      expect(result).toContain("...");
    });

    it("preserves the last 60 chars in truncated paths", () => {
      const tail = "x".repeat(60);
      const long = "/prefix/" + "a".repeat(80) + "/" + tail;
      const result = shortenPath(long);
      expect(result).toContain(tail);
    });
  });

  // ---------------------------------------------------------------------------
  // generateCategory
  // ---------------------------------------------------------------------------
  describe("generateCategory", () => {
    it("write → file_create", () => {
      expect(generateCategory("write", { file_path: "/a.ts" })).toBe("file_create");
    });

    it("Write (case insensitive) → file_create", () => {
      expect(generateCategory("Write", { file_path: "/a.ts" })).toBe("file_create");
    });

    it("edit → file_edit", () => {
      expect(generateCategory("edit", {})).toBe("file_edit");
    });

    it("read → other", () => {
      expect(generateCategory("read", {})).toBe("other");
    });

    it("bash → command (generic)", () => {
      expect(generateCategory("bash", { command: "echo hi" })).toBe("command");
    });

    it("bash rm → file_delete", () => {
      expect(generateCategory("bash", { command: "rm foo.txt" })).toBe("file_delete");
    });

    it("bash mv → file_edit", () => {
      expect(generateCategory("bash", { command: "mv a.txt b.txt" })).toBe("file_edit");
    });

    it("unknown tool → other", () => {
      expect(generateCategory("my_custom_tool", {})).toBe("other");
    });
  });

  // ---------------------------------------------------------------------------
  // getActionIcon
  // ---------------------------------------------------------------------------
  describe("getActionIcon", () => {
    it("file_edit → pencil", () => {
      expect(getActionIcon("file_edit")).toBe("pencil");
    });

    it("file_create → file-plus", () => {
      expect(getActionIcon("file_create")).toBe("file-plus");
    });

    it("file_delete → trash-2", () => {
      expect(getActionIcon("file_delete")).toBe("trash-2");
    });

    it("command → terminal", () => {
      expect(getActionIcon("command")).toBe("terminal");
    });

    it("unknown category → circle-dot", () => {
      expect(getActionIcon("nonexistent_category")).toBe("circle-dot");
    });
  });

  // ---------------------------------------------------------------------------
  // generateDescription
  // ---------------------------------------------------------------------------
  describe("generateDescription", () => {
    let tmpDir: string;

    beforeEach(async () => {
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "desc-gen-test-"));
    });

    afterEach(async () => {
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it("write new file → 'Created ...'", () => {
      const nonExistent = path.join(tmpDir, "new-file.ts");
      const desc = generateDescription("write", { file_path: nonExistent });
      expect(desc).toMatch(/^Created /);
    });

    it("write existing file → 'Overwrote ...'", async () => {
      const existing = path.join(tmpDir, "existing.ts");
      await fs.writeFile(existing, "content");
      const desc = generateDescription("write", { file_path: existing });
      expect(desc).toMatch(/^Overwrote /);
    });

    it("edit → 'Edited ...'", () => {
      const desc = generateDescription("edit", { file_path: "/src/app.ts" });
      expect(desc).toMatch(/^Edited /);
    });

    it("bash rm → 'Deleted ...'", () => {
      const desc = generateDescription("bash", { command: "rm myfile.txt" });
      expect(desc).toMatch(/^Deleted /);
    });

    it("bash mv → 'Moved ...'", () => {
      const desc = generateDescription("bash", { command: "mv old.txt new.txt" });
      expect(desc).toMatch(/^Moved /);
    });

    it("bash npm install → 'Ran: npm install ...'", () => {
      const desc = generateDescription("bash", {
        command: "npm install lodash",
      });
      expect(desc).toMatch(/^Ran: npm install/);
    });

    it("unknown tool → 'Used toolName'", () => {
      const desc = generateDescription("myTool", {});
      expect(desc).toBe("Used myTool");
    });

    it("edit with no file_path → 'Edited a file'", () => {
      const desc = generateDescription("edit", {});
      expect(desc).toBe("Edited a file");
    });

    it("read → 'Read ...'", () => {
      const desc = generateDescription("read", { file_path: "/src/index.ts" });
      expect(desc).toMatch(/^Read /);
    });

    it("bash git → 'Ran: git ...'", () => {
      const desc = generateDescription("bash", { command: "git status" });
      expect(desc).toMatch(/^Ran: git status/);
    });

    it("bash long command → truncated at 80 chars with ...", () => {
      const longCmd = "echo " + "x".repeat(200);
      const desc = generateDescription("bash", { command: longCmd });
      expect(desc.length).toBeLessThanOrEqual(90); // "Ran: " + 80 + "..."
      expect(desc).toContain("...");
    });
  });
});
