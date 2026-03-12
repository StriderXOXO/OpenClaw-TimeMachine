import { describe, it, expect } from "vitest";
import { resolve } from "node:path";
import { detectAffectedFiles } from "../src/analysis/file-detector.js";

describe("detectAffectedFiles", () => {
  describe("write tool", () => {
    it("should return the file_path for a write tool call", () => {
      expect(detectAffectedFiles("write", { file_path: "/tmp/foo.txt" })).toEqual(["/tmp/foo.txt"]);
    });
  });

  describe("edit tool", () => {
    it("should resolve a relative path against cwd", () => {
      const cwd = "/home/user/project";
      const result = detectAffectedFiles("edit", { path: "relative.txt" }, cwd);
      expect(result).toEqual([resolve(cwd, "relative.txt")]);
    });
  });

  describe("bash tool", () => {
    it("should detect affected files from a bash command and resolve against cwd", () => {
      const cwd = "/home/user/project";
      const result = detectAffectedFiles("bash", { command: "rm file.txt" }, cwd);
      expect(result).toEqual([resolve(cwd, "file.txt")]);
    });
  });

  describe("read-only tools", () => {
    it("should return empty array for read tool", () => {
      expect(detectAffectedFiles("read", { file_path: "/tmp/foo.txt" })).toEqual([]);
    });

    it("should return empty array for browser tool", () => {
      expect(detectAffectedFiles("browser", { url: "https://example.com" })).toEqual([]);
    });
  });

  describe("unknown tools", () => {
    it("should return empty array for an unrecognized tool", () => {
      expect(detectAffectedFiles("unknown_tool", { file_path: "/tmp/foo.txt" })).toEqual([]);
    });
  });

  describe("apply_patch tool", () => {
    it("should resolve the path parameter against cwd", () => {
      const cwd = "/home/user/project";
      const result = detectAffectedFiles("apply_patch", { path: "file.ts" }, cwd);
      expect(result).toEqual([resolve(cwd, "file.ts")]);
    });
  });

  describe("case insensitive matching", () => {
    it("should handle Write (capitalized)", () => {
      expect(detectAffectedFiles("Write", { file_path: "/tmp/foo.txt" })).toEqual(["/tmp/foo.txt"]);
    });

    it("should handle EDIT (uppercase)", () => {
      const cwd = "/home/user/project";
      const result = detectAffectedFiles("EDIT", { path: "relative.txt" }, cwd);
      expect(result).toEqual([resolve(cwd, "relative.txt")]);
    });
  });
});
