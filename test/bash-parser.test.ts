import { describe, it, expect } from "vitest";
import { parseBashCommand, categorizeCommand } from "../src/analysis/bash-parser.js";

describe("parseBashCommand", () => {
  describe("rm", () => {
    it("should detect a simple rm target", () => {
      expect(parseBashCommand("rm file.txt")).toEqual(["file.txt"]);
    });

    it("should detect rm -rf with a directory target", () => {
      expect(parseBashCommand("rm -rf dir/")).toEqual(["dir/"]);
    });
  });

  describe("mv", () => {
    it("should return both source and destination", () => {
      expect(parseBashCommand("mv src dest")).toEqual(["src", "dest"]);
    });
  });

  describe("cp", () => {
    it("should return only the destination", () => {
      expect(parseBashCommand("cp src dest")).toEqual(["dest"]);
    });
  });

  describe("touch", () => {
    it("should detect the created file", () => {
      expect(parseBashCommand("touch newfile")).toEqual(["newfile"]);
    });
  });

  describe("redirects", () => {
    it("should detect > redirect target", () => {
      expect(parseBashCommand('echo "hi" > file.txt')).toEqual(["file.txt"]);
    });

    it("should detect >> append redirect target", () => {
      expect(parseBashCommand("cat foo >> bar.txt")).toEqual(["bar.txt"]);
    });
  });

  describe("tee", () => {
    it("should detect the output file", () => {
      expect(parseBashCommand("tee output.log")).toEqual(["output.log"]);
    });
  });

  describe("sed", () => {
    it("should detect file when -i flag is present", () => {
      expect(parseBashCommand("sed -i 's/a/b/' file.txt")).toEqual(["file.txt"]);
    });

    it("should return empty when -i flag is absent", () => {
      expect(parseBashCommand("sed 's/a/b/' file.txt")).toEqual([]);
    });
  });

  describe("curl", () => {
    it("should detect -o output file", () => {
      expect(parseBashCommand("curl -o file.zip http://example.com")).toEqual(["file.zip"]);
    });
  });

  describe("wget", () => {
    it("should detect -O output file", () => {
      expect(parseBashCommand("wget -O out.html http://example.com")).toEqual(["out.html"]);
    });
  });

  describe("chmod", () => {
    it("should detect the target file (skipping the mode)", () => {
      expect(parseBashCommand("chmod 755 script.sh")).toEqual(["script.sh"]);
    });
  });

  describe("chained commands", () => {
    it("should detect files from both sides of &&", () => {
      expect(parseBashCommand("rm a && touch b")).toEqual(["a", "b"]);
    });
  });

  describe("git checkout", () => {
    it("should detect files after -- in git checkout", () => {
      expect(parseBashCommand("git checkout -- file.txt")).toEqual(["file.txt"]);
    });
  });

  describe("edge cases", () => {
    it("should return empty array for empty string", () => {
      expect(parseBashCommand("")).toEqual([]);
    });

    it("should return empty array for null/undefined input", () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(parseBashCommand(null as any)).toEqual([]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(parseBashCommand(undefined as any)).toEqual([]);
    });
  });
});

describe("categorizeCommand", () => {
  it('should categorize rm as "file_delete"', () => {
    expect(categorizeCommand("rm file.txt")).toBe("file_delete");
  });

  it('should categorize cp as "file_create"', () => {
    expect(categorizeCommand("cp src dest")).toBe("file_create");
  });

  it('should categorize sed -i as "file_edit"', () => {
    expect(categorizeCommand("sed -i 's/a/b/' file.txt")).toBe("file_edit");
  });

  it('should categorize ls as "command"', () => {
    expect(categorizeCommand("ls")).toBe("command");
  });

  it('should categorize empty/null input as "command"', () => {
    expect(categorizeCommand("")).toBe("command");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(categorizeCommand(null as any)).toBe("command");
  });
});
